"""
Catraca do Conquista Park — ponte do portão + simulador da Topdata Fit 4 + balcão.

Aplicativo do Windows, FORA do sistema de ingressos. Duas abas:

  PORTÃO  — faz o papel da catraca e da ponte. Lê a pulseira (botão, digitado ou leitor USB,
            que "digita" e aperta Enter), pergunta ao sistema em POST /api/catraca/passagem e
            obedece: gira pra dentro, gira pra fora ou nega.
  BALCÃO  — antes de sair, a moça lê a pulseira, vê o consumo, recebe e DÁ BAIXA na comanda.
            Só depois disso a catraca deixa sair.

Pensado pra não parar o portão:
  - cada leitura tem um id; se a rede engasga, reenvia o MESMO id (o sistema não conta duas vezes);
  - sem internet, a ENTRADA segue pela lista guardada (quem podia entrar), cada pulseira uma vez;
    a SAÍDA não abre sozinha (não dá pra saber se houve baixa): o gerente libera com PIN e motivo;
  - tudo que aconteceu sem internet fica guardado em disco e sobe sozinho quando ela volta;
  - a ponte avisa se a pessoa girou ou desistiu (desistência não gasta a entrada nem a saída);
  - login vencido renova sozinho; leitura repetida do leitor em 3 s é ignorada;
  - erro inesperado não fecha o aplicativo: vai pro catraca.log e aparece na barra de baixo.

Só usa o Python padrão (tkinter, urllib). Configuração em config.json ao lado.
"""
import json
import logging
import math
import os
import queue
import shutil
import subprocess
import threading
import time
import tkinter as tk
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from http.cookiejar import CookieJar
from logging.handlers import RotatingFileHandler
from pathlib import Path
from tkinter import simpledialog, ttk

try:
    import winsound
except ImportError:  # fora do Windows: sem bipe
    winsound = None

PASTA = Path(__file__).resolve().parent
CONFIG = PASTA / "config.json"
PENDENTES = PASTA / "pendentes.json"
LISTA = PASTA / "lista-offline.json"
PADRAO = {
    "servidor": "http://localhost:3105",
    "email": "dono@fazendapark.com.br",
    "evento": "",
    "portao": "portao-1",
    "pin_gerente": "1234",
    "segundos_para_girar": 6,
}

PULSEIRAS_TESTE = [
    ("0000001001", "Maria", "hoje, sem consumo"),
    ("0000001002", "Ana", "hoje, deve R$ 45"),
    ("2012034017", "Cartão 1", "cartão de verdade"),
    ("0110264695", "Cartão 2", "cartão de verdade"),
    ("0000001003", "Pedro", "ingresso de amanhã"),
    ("0000001004", "Bloqueada", "pulseira perdida"),
    ("0000001005", "Sem ingresso", "pulseira solta"),
    ("9999999999", "Desconhecida", "não cadastrada"),
]

FUNDO = "#20242a"
CORPO = "#2b2f33"
VISOR = "#9fc23c"
VISOR_TXT = "#1d2a07"
VERDE = "#2fbf61"
VERMELHO = "#e04848"
AMARELO = "#e0a848"
CINZA = "#c9ced4"
TEXTO = "#c3c9cf"
APAGADO = "#9aa3ab"

FORMAS = [("dinheiro", "Dinheiro"), ("pix", "Pix"), ("debito", "Débito"), ("credito", "Crédito")]

log = logging.getLogger("catraca")
log.setLevel(logging.INFO)
_h = RotatingFileHandler(PASTA / "catraca.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8")
_h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
log.addHandler(_h)


# ==================================================================== utilidades
def ler_json(caminho, padrao):
    try:
        return json.loads(caminho.read_text(encoding="utf-8"))
    except Exception:
        return padrao


def gravar_json(caminho, dado):
    """Grava num arquivo temporário e troca: queda de energia no meio não corrompe o arquivo."""
    tmp = caminho.with_suffix(caminho.suffix + ".tmp")
    tmp.write_text(json.dumps(dado, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, caminho)


def agora_iso():
    return datetime.now(timezone.utc).isoformat()


def reais(cents):
    v = f"{int(cents or 0) / 100:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"R$ {v}"


def cents_do_texto(t):
    """'50' → 5000, '12,50' → 1250, 'R$ 1.234,56' → 123456. Inválido → None."""
    s = str(t or "").replace("R$", "").replace(" ", "").strip()
    if not s:
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        v = round(float(s) * 100)
    except ValueError:
        return None
    return v if v >= 0 else None


def uid_limpo(t):
    return "".join(ch for ch in str(t or "") if ch.isalnum())[:40]


class SemRede(Exception):
    """O servidor não respondeu (cabo, internet, servidor fora)."""


# ==================================================================== conversa com o sistema
class Servidor:
    """Fala com o sistema de ingressos. Guarda o login e renova sozinho se vencer."""

    def __init__(self):
        self.base = ""
        self.email = ""
        self._senha = ""
        self.cookies = CookieJar()
        self.http = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))
        self.simular_queda = False
        self._trava = threading.Lock()

    def _abrir(self, metodo, caminho, corpo, timeout):
        if self.simular_queda:
            raise SemRede("queda simulada")
        dados = json.dumps(corpo).encode() if corpo is not None else None
        req = urllib.request.Request(self.base + caminho, data=dados, method=metodo, headers={
            "content-type": "application/json", "origin": self.base, "accept": "application/json"})
        try:
            with self.http.open(req, timeout=timeout) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.loads(e.read() or b"null")
            except Exception:
                return e.code, None
        except (urllib.error.URLError, OSError, TimeoutError) as e:
            raise SemRede(str(e)) from e
        except ValueError:  # resposta que não é JSON (proxy, página de erro)
            return 502, None

    def entrar(self, base, email, senha):
        self.base, self.email, self._senha = base.rstrip("/"), email, senha
        self.cookies.clear()
        return self._abrir("POST", "/api/auth/entrar", {"email": email, "senha": senha}, 10)

    def chamar(self, metodo, caminho, corpo=None, timeout=6):
        """Devolve (status, json). Sem rede: levanta SemRede. Login vencido: renova e repete uma vez."""
        st, r = self._abrir(metodo, caminho, corpo, timeout)
        if st == 401 and self._senha:
            with self._trava:
                log.info("login vencido, renovando")
                self.cookies.clear()
                st2, _ = self._abrir("POST", "/api/auth/entrar", {"email": self.email, "senha": self._senha}, 10)
            if st2 == 200:
                st, r = self._abrir(metodo, caminho, corpo, timeout)
        return st, r


# ==================================================================== o que sobe depois
class Fila:
    """Leituras, giros e liberações feitos sem internet. Fica em disco até o sistema confirmar."""

    def __init__(self):
        self._trava = threading.Lock()
        self.itens = ler_json(PENDENTES, [])
        if not isinstance(self.itens, list):
            self.itens = []

    def __len__(self):
        with self._trava:
            return len(self.itens)

    def por(self, caminho, corpo):
        with self._trava:
            self.itens.append({"caminho": caminho, "corpo": corpo, "tentativas": 0})
            gravar_json(PENDENTES, self.itens)

    def primeiro(self):
        with self._trava:
            return self.itens[0] if self.itens else None

    def tirar_primeiro(self):
        with self._trava:
            if self.itens:
                self.itens.pop(0)
                gravar_json(PENDENTES, self.itens)

    def marcar_tentativa(self):
        with self._trava:
            if self.itens:
                self.itens[0]["tentativas"] = self.itens[0].get("tentativas", 0) + 1
                gravar_json(PENDENTES, self.itens)

    def limpar(self):
        with self._trava:
            self.itens = []
            gravar_json(PENDENTES, self.itens)


# ==================================================================== aplicativo
class App:
    def __init__(self, raiz):
        self.raiz = raiz
        self.cfg = {**PADRAO, **ler_json(CONFIG, {})}
        self.srv = Servidor()
        self.fila_envio = Fila()
        self.lista = ler_json(LISTA, {"eventId": "", "geradaEm": None, "pulseiras": {}, "usados": []})
        self.eventos = []
        self.conectado = False   # login feito
        self.online = False      # sistema respondendo agora
        self.ocupado = False
        self.angulo = 90.0
        self.volta = None
        self.dentro = 0
        self.ultima_leitura = ("", "", 0.0)
        self.cardapio = {"itens": [], "pontos": []}
        self.itens = []
        self.balcao_conta = None
        self.ui = queue.Queue()

        raiz.report_callback_exception = self._erro_na_tela
        raiz.title("Catraca — Conquista Park")
        raiz.configure(bg=FUNDO)
        raiz.geometry("1060x720")
        raiz.minsize(940, 660)
        raiz.protocol("WM_DELETE_WINDOW", self._fechar)

        estilo = ttk.Style()
        estilo.theme_use("clam")
        estilo.configure("Treeview", rowheight=24, font=("Segoe UI", 9))
        estilo.configure("Treeview.Heading", font=("Segoe UI", 9, "bold"))
        estilo.configure("TNotebook", background=FUNDO, borderwidth=0)
        estilo.configure("TNotebook.Tab", font=("Segoe UI", 10, "bold"), padding=(18, 7),
                         background="#353a40", foreground="#c3c9cf", borderwidth=0)
        estilo.map("TNotebook.Tab", background=[("selected", VERDE), ("active", "#454b52")],
                   foreground=[("selected", "#0b2614"), ("active", "white")], expand=[("selected", (0, 0, 0, 0))])

        self._montar_conexao()
        self._montar_rodape()  # antes das abas: senão as abas comem o espaço da barra de baixo
        self.abas = ttk.Notebook(raiz)
        self.abas.pack(fill="both", expand=True, padx=14)
        aba_p = tk.Frame(self.abas, bg=FUNDO)
        aba_b = tk.Frame(self.abas, bg=FUNDO)
        self.abas.add(aba_p, text="  Portão (catraca)  ")
        self.abas.add(aba_b, text="  Balcão (baixa da comanda)  ")
        self.abas.bind("<<NotebookTabChanged>>", lambda _e: self._foco_da_aba())
        self._montar_catraca(aba_p)
        self._montar_painel(aba_p)
        self._montar_balcao(aba_b)

        self._visor("CONQUISTA PARK", "SEM CONEXAO")
        self._desenhar_bracos()
        self._bombear()
        threading.Thread(target=self._sincronizar_sempre, daemon=True).start()
        log.info("aplicativo aberto; %d pendente(s) da última vez", len(self.fila_envio))
        if "localhost" in self.cfg["servidor"] or "127.0.0.1" in self.cfg["servidor"]:
            self.ent_senha.insert(0, "diamond123")  # senha do banco de TESTE local
            self.raiz.after(300, self.conectar)

    # ---------------------------------------------------------------- linhas de fundo → tela
    def _na_tela(self, fn, *args):
        """As linhas de fundo nunca mexem na tela direto: deixam o recado aqui."""
        self.ui.put((fn, args))

    def _bombear(self):
        try:
            while True:
                fn, args = self.ui.get_nowait()
                try:
                    fn(*args)
                except Exception:
                    log.exception("erro ao atualizar a tela")
        except queue.Empty:
            pass
        self.raiz.after(50, self._bombear)

    def _em_fundo(self, trabalho, depois):
        def fazer():
            try:
                res = trabalho()
            except SemRede as e:
                res = e
            except Exception as e:  # nunca derruba o aplicativo
                log.exception("erro em segundo plano")
                res = e
            self._na_tela(depois, res)
        threading.Thread(target=fazer, daemon=True).start()

    def _erro_na_tela(self, tipo, valor, tb):
        log.error("erro na tela", exc_info=(tipo, valor, tb))
        self.ocupado = False
        self._rodape(f"Erro inesperado: {valor}. Detalhes em catraca.log. O aplicativo continua funcionando.", VERMELHO)

    def _fechar(self):
        n = len(self.fila_envio)
        if n:
            log.info("fechando com %d pendente(s); sobem na próxima vez que abrir", n)
        self.raiz.destroy()

    # ================================================================ montagem: topo e rodapé
    def _montar_conexao(self):
        f = tk.Frame(self.raiz, bg=FUNDO)
        f.pack(fill="x", padx=14, pady=10)
        rot = {"bg": FUNDO, "fg": TEXTO, "font": ("Segoe UI", 9)}
        for col, txt in enumerate(("Servidor", "E-mail", "Senha", "", "Evento")):
            if txt:
                tk.Label(f, text=txt, **rot).grid(row=0, column=col, sticky="w", padx=(0 if col == 0 else 8, 0))
        self.ent_srv = ttk.Entry(f, width=28)
        self.ent_srv.insert(0, self.cfg["servidor"])
        self.ent_email = ttk.Entry(f, width=26)
        self.ent_email.insert(0, self.cfg["email"])
        self.ent_senha = ttk.Entry(f, width=14, show="•")
        self.ent_senha.bind("<Return>", lambda _e: self.conectar())
        self.ent_srv.grid(row=1, column=0)
        self.ent_email.grid(row=1, column=1, padx=(8, 0))
        self.ent_senha.grid(row=1, column=2, padx=(8, 0))
        self.bt_con = ttk.Button(f, text="Conectar", command=self.conectar)
        self.bt_con.grid(row=1, column=3, padx=(8, 0))
        self.cmb_evento = ttk.Combobox(f, state="readonly", width=34)
        self.cmb_evento.grid(row=1, column=4, padx=(8, 0))
        self.cmb_evento.bind("<<ComboboxSelected>>", lambda _e: self._evento_escolhido())

    def _montar_rodape(self):
        f = tk.Frame(self.raiz, bg="#181b20")
        f.pack(fill="x", side="bottom")
        self.lbl_rede = tk.Label(f, text="● Desconectado", bg="#181b20", fg=AMARELO, font=("Segoe UI", 9, "bold"))
        self.lbl_rede.pack(side="left", padx=(14, 10), pady=6)
        self.lbl_rodape = tk.Label(f, text="", bg="#181b20", fg=TEXTO, font=("Segoe UI", 9), anchor="w")
        self.lbl_rodape.pack(side="left", fill="x", expand=True)
        self.var_queda = tk.BooleanVar(value=False)
        tk.Checkbutton(f, text="Simular queda de internet", variable=self.var_queda, command=self._queda,
                       bg="#181b20", fg=TEXTO, selectcolor="#181b20", activebackground="#181b20",
                       activeforeground="white", font=("Segoe UI", 9)).pack(side="right", padx=14)

    def _rodape(self, texto, cor=TEXTO):
        self.lbl_rodape.config(text=texto, fg=cor)

    def _queda(self):
        self.srv.simular_queda = self.var_queda.get()
        self._rodape("Internet desligada de mentira: a catraca segue pela lista guardada." if self.srv.simular_queda
                     else "Internet de volta. O que ficou guardado sobe sozinho.", AMARELO)
        self._marcar_rede(False if self.srv.simular_queda else self.online)

    def _marcar_rede(self, online):
        self.online = online
        n = len(self.fila_envio)
        lista_n = len(self.lista.get("pulseiras") or {})
        if not self.conectado:
            self.lbl_rede.config(text="● Desconectado", fg=AMARELO)
        elif online:
            extra = f" · enviando {n} guardada(s)" if n else ""
            self.lbl_rede.config(text=f"● Online{extra}", fg=VERDE)
        else:
            self.lbl_rede.config(text=f"● SEM INTERNET · {n} guardada(s) · lista com {lista_n} pulseira(s)",
                                 fg=VERMELHO)

    # ================================================================ montagem: portão
    def _montar_catraca(self, pai):
        c = tk.Frame(pai, bg=CORPO, highlightthickness=4, highlightbackground="#3b4046")
        c.pack(side="left", fill="y", padx=(0, 14), pady=12)
        self.corpo = c

        visor = tk.Frame(c, bg=VISOR, padx=12, pady=8)
        visor.pack(fill="x", padx=16, pady=(16, 10))
        fonte = ("Consolas", 20, "bold")
        self.l1 = tk.Label(visor, bg=VISOR, fg=VISOR_TXT, font=fonte, width=16, anchor="w")
        self.l2 = tk.Label(visor, bg=VISOR, fg=VISOR_TXT, font=fonte, width=16, anchor="w")
        self.l1.pack(anchor="w")
        self.l2.pack(anchor="w")

        self.cv = tk.Canvas(c, width=340, height=190, bg=CORPO, highlightthickness=0)
        self.cv.pack()
        self.led_v = self.cv.create_oval(148, 6, 164, 22, fill="#1c4d2c", outline="")
        self.led_r = self.cv.create_oval(176, 6, 192, 22, fill="#5a2626", outline="")
        self.cv.create_oval(110, 45, 230, 165, fill="#3b4046", outline="")
        self.bracos = [self.cv.create_line(0, 0, 0, 0, width=9, fill=CINZA, capstyle="round") for _ in range(3)]
        self.cv.create_oval(160, 95, 180, 115, fill="#555c63", outline="")

        self.sentido = tk.StringVar(value="entrada")
        lados = tk.Frame(c, bg=CORPO)
        lados.pack(fill="x", padx=16, pady=(4, 8))
        for valor, txt, lado in (("entrada", "Lado de fora → entrar", (0, 4)), ("saida", "Lado de dentro → sair", (4, 0))):
            tk.Radiobutton(lados, text=txt, value=valor, variable=self.sentido, indicatoron=False,
                           command=lambda: self.ent_uid.focus_set(), **self._estilo_lado()).pack(
                side="left", fill="x", expand=True, padx=lado)

        tk.Label(c, text="Número da pulseira (leitor USB ou digite e Enter)", bg=CORPO, fg=TEXTO,
                 font=("Segoe UI", 9)).pack(anchor="w", padx=16)
        linha = tk.Frame(c, bg=CORPO)
        linha.pack(fill="x", padx=16, pady=(4, 6))
        self.ent_uid = tk.Entry(linha, font=("Consolas", 14), bg="#1e2226", fg="white", insertbackground="white",
                                relief="flat")
        self.ent_uid.pack(side="left", fill="x", expand=True, ipady=6)
        self.ent_uid.bind("<Return>", lambda _e: self.ler())
        tk.Button(linha, text="Encostar", command=self.ler, bg=VERDE, fg="#0b2614", relief="flat",
                  font=("Segoe UI", 10, "bold"), padx=12).pack(side="left", padx=(8, 0))

        self.var_desiste = tk.BooleanVar(value=False)
        tk.Checkbutton(c, text="Simular: a pessoa desiste e não gira", variable=self.var_desiste, bg=CORPO,
                       fg=TEXTO, selectcolor=CORPO, activebackground=CORPO, activeforeground="white",
                       font=("Segoe UI", 9)).pack(anchor="w", padx=12)
        tk.Button(c, text="Liberar na mão (gerente)", command=self.liberar_gerente, bg="#4a4f56", fg="white",
                  relief="flat", font=("Segoe UI", 9, "bold"), pady=6).pack(fill="x", padx=16, pady=(6, 4))
        self.lbl_dentro = tk.Label(c, bg=CORPO, fg=TEXTO, font=("Segoe UI", 9))
        self.lbl_dentro.pack(anchor="w", padx=16, pady=(0, 12))
        self._contar(0)

    def _estilo_lado(self):
        return {"bg": "#353a40", "fg": "#e9ecef", "selectcolor": "#1f6b3a", "activebackground": "#2f6b45",
                "activeforeground": "white", "relief": "flat", "font": ("Segoe UI", 9), "pady": 8}

    def _montar_painel(self, pai):
        p = tk.Frame(pai, bg=FUNDO)
        p.pack(side="left", fill="both", expand=True, pady=12)
        tk.Label(p, text="Pulseiras de teste", bg=FUNDO, fg="white", font=("Segoe UI", 11, "bold")).pack(anchor="w")
        tk.Label(p, text="Clique para encostar no lado escolhido.", bg=FUNDO, fg=APAGADO,
                 font=("Segoe UI", 9)).pack(anchor="w", pady=(0, 6))
        grade = tk.Frame(p, bg=FUNDO)
        grade.pack(fill="x")
        for i, (uid, nome, dica) in enumerate(PULSEIRAS_TESTE):
            tk.Button(grade, text=f"{nome}\n{dica}\n{uid}", justify="left", anchor="w", bg="white", fg="#1c2a1f",
                      relief="flat", font=("Segoe UI", 9), padx=10, pady=6,
                      command=lambda u=uid: self.ler(u)).grid(row=i // 4, column=i % 4, sticky="nsew", padx=3, pady=3)
        for col in range(4):
            grade.columnconfigure(col, weight=1)

        topo = tk.Frame(p, bg=FUNDO)
        topo.pack(fill="x", pady=(14, 6))
        tk.Label(topo, text="Últimas passagens", bg=FUNDO, fg="white", font=("Segoe UI", 11, "bold")).pack(side="left")
        self.btn_zerar = ttk.Button(topo, text="Zerar histórico", command=self.zerar)
        self.btn_zerar.pack(side="right")
        self.hist = ttk.Treeview(p, columns=("hora", "lado", "quem", "msg"), show="headings", height=14)
        for col, txt, larg in (("hora", "Hora", 70), ("lado", "Lado", 70), ("quem", "Pessoa", 140),
                               ("msg", "Resultado", 330)):
            self.hist.heading(col, text=txt)
            self.hist.column(col, width=larg, anchor="w")
        self.hist.tag_configure("sim", foreground="#1f7a3f")
        self.hist.tag_configure("nao", foreground="#b42f2f")
        self.hist.tag_configure("off", foreground="#a06a10")
        self.hist.pack(fill="both", expand=True)

    def _historico(self, lado, quem, msg, tag):
        lado_txt = {"entrada": "Entrada", "saida": "Saída", "balcao": "Balcão"}.get(lado, lado)
        self.hist.insert("", 0, values=(time.strftime("%H:%M:%S"), lado_txt, quem, msg), tags=(tag,))
        filhos = self.hist.get_children()
        if len(filhos) > 300:
            self.hist.delete(*filhos[300:])

    # ================================================================ montagem: balcão
    def _montar_balcao(self, pai):
        esq = tk.Frame(pai, bg=FUNDO)
        esq.pack(side="left", fill="both", expand=True, pady=12)
        dir_ = tk.Frame(pai, bg=FUNDO, width=360)
        dir_.pack(side="left", fill="y", padx=(14, 0), pady=12)

        tk.Label(esq, text="Ler a pulseira de quem vai sair", bg=FUNDO, fg="white",
                 font=("Segoe UI", 11, "bold")).pack(anchor="w")
        tk.Label(esq, text="Encoste no leitor USB (ou digite e Enter). Também dá pra clicar numa pulseira de teste.",
                 bg=FUNDO, fg=APAGADO, font=("Segoe UI", 9)).pack(anchor="w", pady=(0, 6))
        linha = tk.Frame(esq, bg=FUNDO)
        linha.pack(fill="x")
        self.ent_balcao = tk.Entry(linha, font=("Consolas", 14), bg="#1e2226", fg="white", insertbackground="white",
                                   relief="flat")
        self.ent_balcao.pack(side="left", fill="x", expand=True, ipady=6)
        self.ent_balcao.bind("<Return>", lambda _e: self.balcao_ler())
        tk.Button(linha, text="Ler", command=self.balcao_ler, bg=VERDE, fg="#0b2614", relief="flat",
                  font=("Segoe UI", 10, "bold"), padx=16).pack(side="left", padx=(8, 0))
        atalhos = tk.Frame(esq, bg=FUNDO)
        atalhos.pack(fill="x", pady=(6, 0))
        for uid, nome, _d in PULSEIRAS_TESTE[:4]:
            tk.Button(atalhos, text=nome, bg="#353a40", fg="white", relief="flat", font=("Segoe UI", 9), padx=10,
                      command=lambda u=uid: self.balcao_ler(u)).pack(side="left", padx=(0, 6))

        self.lbl_cliente = tk.Label(esq, text="Nenhuma pulseira lida.", bg=FUNDO, fg="white",
                                    font=("Segoe UI", 13, "bold"), anchor="w", justify="left")
        self.lbl_cliente.pack(anchor="w", pady=(14, 4))
        self.consumo = ttk.Treeview(esq, columns=("item", "qtd", "valor"), show="headings", height=10)
        for col, txt, larg, anc in (("item", "Item", 260, "w"), ("qtd", "Qtd", 60, "center"), ("valor", "Valor", 110, "e")):
            self.consumo.heading(col, text=txt)
            self.consumo.column(col, width=larg, anchor=anc)
        self.consumo.tag_configure("cancelado", foreground="#9aa3ab")
        self.consumo.pack(fill="both", expand=True)
        self.lbl_totais = tk.Label(esq, text="", bg=FUNDO, fg=TEXTO, font=("Segoe UI", 11), anchor="w")
        self.lbl_totais.pack(anchor="w", pady=(6, 0))

        bar = tk.Frame(esq, bg=FUNDO)
        bar.pack(fill="x", pady=(10, 0))
        tk.Label(bar, text="Teste: lançar no bar", bg=FUNDO, fg=APAGADO, font=("Segoe UI", 9)).pack(side="left")
        self.cmb_item = ttk.Combobox(bar, state="readonly", width=30)
        self.cmb_item.pack(side="left", padx=(8, 0))
        self.spn_qtd = ttk.Spinbox(bar, from_=1, to=20, width=4)
        self.spn_qtd.set(1)
        self.spn_qtd.pack(side="left", padx=(6, 0))
        ttk.Button(bar, text="Lançar", command=self.lancar).pack(side="left", padx=(6, 0))

        # direita: receber e dar baixa
        tk.Label(dir_, text="Receber e dar baixa", bg=FUNDO, fg="white", font=("Segoe UI", 11, "bold")).pack(anchor="w")
        self.lbl_falta = tk.Label(dir_, text="—", bg=FUNDO, fg="white", font=("Segoe UI", 26, "bold"), anchor="w")
        self.lbl_falta.pack(anchor="w", pady=(4, 8))
        self.forma = tk.StringVar(value="pix")
        formas = tk.Frame(dir_, bg=FUNDO)
        formas.pack(fill="x")
        for i, (valor, txt) in enumerate(FORMAS):
            tk.Radiobutton(formas, text=txt, value=valor, variable=self.forma, indicatoron=False,
                           command=self._forma_mudou, width=9, **self._estilo_lado()).grid(
                row=0, column=i, padx=2, sticky="ew")
        self.frm_dinheiro = tk.Frame(dir_, bg=FUNDO)
        self.frm_dinheiro.pack(fill="x", pady=(10, 0))
        tk.Label(self.frm_dinheiro, text="Recebido em dinheiro (R$)", bg=FUNDO, fg=TEXTO,
                 font=("Segoe UI", 9)).pack(anchor="w")
        self.ent_recebido = tk.Entry(self.frm_dinheiro, font=("Consolas", 14), bg="#1e2226", fg="white",
                                     insertbackground="white", relief="flat", width=12)
        self.ent_recebido.pack(anchor="w", ipady=4, pady=(2, 0))
        self.ent_recebido.bind("<KeyRelease>", lambda _e: self._troco())
        self.lbl_troco = tk.Label(self.frm_dinheiro, text="", bg=FUNDO, fg=TEXTO, font=("Segoe UI", 11, "bold"))
        self.lbl_troco.pack(anchor="w", pady=(4, 0))
        self.bt_baixa = tk.Button(dir_, text="Dar baixa", command=self.dar_baixa, bg=VERDE, fg="#0b2614",
                                  relief="flat", font=("Segoe UI", 12, "bold"), pady=12, state="disabled")
        self.bt_baixa.pack(fill="x", pady=(14, 8))
        self.lbl_aviso = tk.Label(dir_, text="", bg=FUNDO, fg="white", font=("Segoe UI", 12, "bold"),
                                  wraplength=330, justify="left", anchor="w", padx=10, pady=10)
        self.lbl_aviso.pack(fill="x")
        self._forma_mudou()

    def _foco_da_aba(self):
        (self.ent_balcao if self.abas.index("current") == 1 else self.ent_uid).focus_set()

    # ================================================================ partes da catraca
    def _visor(self, a, b):
        self.l1.config(text=(a or "")[:16])
        self.l2.config(text=(b or "")[:16])

    def _luz(self, cor):
        self.cv.itemconfig(self.led_v, fill=VERDE if cor == "verde" else "#1c4d2c")
        self.cv.itemconfig(self.led_r, fill=VERMELHO if cor == "vermelha" else "#5a2626")
        self.corpo.config(highlightbackground={"verde": VERDE, "vermelha": VERMELHO}.get(cor, "#3b4046"))

    def _desenhar_bracos(self):
        cx, cy, r = 170, 105, 70
        for i, braco in enumerate(self.bracos):
            a = math.radians(self.angulo + i * 120)
            self.cv.coords(braco, cx, cy, cx + r * math.cos(a), cy - r * math.sin(a))

    def _girar(self, sentido, depois):
        alvo = self.angulo + (-120 if sentido == "entrada" else 120)
        passos = 24
        delta = (alvo - self.angulo) / passos

        def passo(n=0):
            if n >= passos:
                self.angulo = alvo % 360
                self._desenhar_bracos()
                depois()
                return
            self.angulo += delta
            self._desenhar_bracos()
            self.raiz.after(30, passo, n + 1)
        passo()

    def _bipe(self, freq, ms):
        if winsound:
            threading.Thread(target=winsound.Beep, args=(freq, ms), daemon=True).start()

    def _contar(self, delta):
        self.dentro = max(0, self.dentro + delta)
        self.lbl_dentro.config(text=f"Passaram por este portão agora: {self.dentro} dentro")

    def _repouso(self, ms=2500):
        if self.volta:
            self.raiz.after_cancel(self.volta)

        def voltar():
            self.volta = None
            self._luz("espera")
            if not self.conectado:
                self._visor("CONQUISTA PARK", "SEM CONEXAO")
            else:
                self._visor("CONQUISTA PARK", "APROXIME" if self.online else "SEM INTERNET")
            if self.abas.index("current") == 0:
                self.ent_uid.focus_set()
        self.volta = self.raiz.after(ms, voltar)

    # ================================================================ conexão
    def conectar(self):
        base, email, senha = self.ent_srv.get().strip(), self.ent_email.get().strip(), self.ent_senha.get()
        if not base.startswith(("http://", "https://")):
            self._rodape("O servidor precisa começar com http:// ou https://", VERMELHO)
            return
        self._rodape("Conectando...", AMARELO)
        self.bt_con.config(state="disabled")

        def trabalho():
            st, _ = self.srv.entrar(base, email, senha)
            if st != 200:
                return "E-mail ou senha não aceitos pelo sistema."
            st, evs = self.srv.chamar("GET", "/api/admin/eventos")
            if st != 200 or not isinstance(evs, list):
                return "Esse login não tem acesso à lista de eventos."
            st, card = self.srv.chamar("GET", "/api/comandas/cardapio")
            card = card if st == 200 and isinstance(card, dict) else {"itens": [], "pontos": []}
            return (evs, card)

        def depois(res):
            self.bt_con.config(state="normal")
            if isinstance(res, SemRede):
                self.conectado = False
                self._rodape("O servidor não respondeu. Confira o endereço e a internet.", VERMELHO)
            elif isinstance(res, Exception):
                self._rodape(f"Falha ao conectar: {res}", VERMELHO)
            elif isinstance(res, str):
                self.conectado = False
                self._rodape(res, VERMELHO)
            else:
                evs, card = res
                self.cfg.update(servidor=base, email=email)
                self.eventos = [e for e in evs if e.get("status") != "cancelado"]
                self.cmb_evento["values"] = [e["nome"] for e in self.eventos]
                escolhido = next((i for i, e in enumerate(self.eventos) if e["id"] == self.cfg.get("evento")), 0)
                if self.eventos:
                    self.cmb_evento.current(escolhido)
                self.cardapio = card
                self.itens = [i for i in card.get("itens", []) if i.get("ativo", True)]
                self.cmb_item["values"] = [f"{i['nome']} — {reais(i.get('precoCents', 0))}" for i in self.itens]
                if self.itens:
                    self.cmb_item.current(0)
                self.conectado = True
                self._evento_escolhido()
                self._marcar_rede(True)
                self._repouso(10)
            self._marcar_rede(self.online)
        self._em_fundo(trabalho, depois)

    def _evento_escolhido(self):
        i = self.cmb_evento.current()
        if i < 0 or i >= len(self.eventos):
            self._rodape("Conectado, mas nenhum evento disponível.", AMARELO)
            return
        ev = self.eventos[i]
        if self.cfg.get("evento") != ev["id"]:
            self.lista = {"eventId": ev["id"], "geradaEm": None, "pulseiras": {}, "usados": []}
        self.cfg["evento"] = ev["id"]
        try:
            gravar_json(CONFIG, self.cfg)
        except OSError:
            log.exception("não gravou config.json")
        self._rodape(f"Conectado a {self.cfg['servidor']} · evento: {ev['nome']}", VERDE)
        threading.Thread(target=self._baixar_lista, daemon=True).start()

    # ================================================================ sincronização (linha de fundo)
    def _sincronizar_sempre(self):
        """Sobe o que ficou guardado e renova a lista de quem pode entrar. Nunca para."""
        proxima_lista = 0.0
        while True:
            try:
                if self.conectado:
                    self._enviar_pendentes()
                    if time.time() >= proxima_lista:
                        self._baixar_lista()
                        proxima_lista = time.time() + 30
            except Exception:
                log.exception("erro na sincronização")
            time.sleep(2)

    def _enviar_pendentes(self):
        while True:
            item = self.fila_envio.primeiro()
            if not item:
                return
            try:
                st, r = self.srv.chamar("POST", item["caminho"], item["corpo"])
            except SemRede:
                self._na_tela(self._marcar_rede, False)
                return
            if st == 200 or (400 <= st < 500 and st not in (401, 408, 429)):
                # 200: subiu. 4xx: o sistema recusou de vez (ex.: giro de leitura que não existe) — fica no log
                if st != 200:
                    log.warning("pendente recusado %s %s: %s", st, item["caminho"], r)
                self.fila_envio.tirar_primeiro()
                self._na_tela(self._marcar_rede, True)
                continue
            self.fila_envio.marcar_tentativa()  # 5xx / 401: tenta de novo depois
            log.warning("pendente não subiu (%s) %s", st, item["caminho"])
            return

    def _baixar_lista(self):
        ev = self.cfg.get("evento")
        if not self.conectado or not ev:
            return
        try:
            st, r = self.srv.chamar("GET", f"/api/catraca/lista?eventId={urllib.parse.quote(ev)}", timeout=15)
        except SemRede:
            self._na_tela(self._marcar_rede, False)
            return
        if st == 200 and isinstance(r, dict):
            usados = self.lista.get("usados", []) if self.lista.get("eventId") == ev else []
            self.lista = {"eventId": ev, "geradaEm": r.get("geradaEm"),
                          "pulseiras": {p["uid"]: p.get("nome", "") for p in r.get("pulseiras", [])},
                          "usados": usados}
            try:
                gravar_json(LISTA, self.lista)
            except OSError:
                log.exception("não gravou a lista offline")
            self._na_tela(self._marcar_rede, True)

    # ================================================================ leitura na catraca
    def ler(self, numero=None):
        uid = uid_limpo(numero if numero is not None else self.ent_uid.get())
        self.ent_uid.delete(0, "end")
        if not uid or self.ocupado:
            return
        sentido = self.sentido.get()
        u, s, t = self.ultima_leitura
        if u == uid and s == sentido and time.time() - t < 3:
            return  # o leitor repetiu a mesma pulseira
        self.ultima_leitura = (uid, sentido, time.time())
        if not self.conectado or not self.cfg.get("evento"):
            self._negar_na_tela(sentido, uid, "SEM CONEXAO", "FACA O LOGIN", "Faça o login e escolha o evento.")
            return
        self.ocupado = True
        self._visor("AGUARDE", "")
        leitura_id = uuid.uuid4().hex
        corpo = {"leituraId": leitura_id, "uid": uid, "sentido": sentido, "eventId": self.cfg["evento"],
                 "portao": self.cfg["portao"], "deviceId": "ponte-windows"}

        def trabalho():
            for tentativa in range(2):  # mesma leitura: o sistema não conta duas vezes
                try:
                    return self.srv.chamar("POST", "/api/catraca/passagem", corpo, timeout=4)
                except SemRede:
                    if tentativa == 1:
                        raise
                    time.sleep(0.4)

        self._em_fundo(trabalho, lambda res: self._resposta(uid, sentido, corpo, res))

    def _resposta(self, uid, sentido, corpo, res):
        if isinstance(res, SemRede):
            self._marcar_rede(False)
            return self._decidir_sem_internet(uid, sentido, corpo)
        if isinstance(res, Exception):
            self.ocupado = False
            return self._negar_na_tela(sentido, uid, "ERRO NA PONTE", "CHAME O GERENTE", f"Erro: {res}")
        self._marcar_rede(True)
        st, r = res
        if st != 200 or not isinstance(r, dict) or "acao" not in r:
            self.ocupado = False
            msg = (r or {}).get("statusMessage") or (r or {}).get("message") or f"Erro {st}"
            if st >= 500:
                log.error("sistema respondeu %s na leitura %s: %s", st, corpo["leituraId"], msg)
            return self._negar_na_tela(sentido, uid, "ERRO NO SISTEMA", "CHAME O GERENTE", msg)
        d = (r.get("display") or ["", ""]) + ["", ""]
        quem = r.get("nome") or uid
        if r["acao"] == "negar":
            self.ocupado = False
            return self._negar_na_tela(sentido, quem, d[0], d[1], r.get("mensagem", ""))
        self._liberar(sentido, quem, d[0], d[1], r.get("mensagem", ""), corpo["leituraId"], offline=False)

    def _decidir_sem_internet(self, uid, sentido, corpo):
        """Sem sistema: entrada pela lista guardada, uma vez por pulseira; saída só com o gerente."""
        lista = self.lista if self.lista.get("eventId") == self.cfg.get("evento") else {}
        pulseiras = lista.get("pulseiras") or {}
        usados = set(lista.get("usados") or [])
        if sentido == "saida":
            self.ocupado = False
            return self._negar_na_tela(sentido, uid, "SEM SISTEMA", "CHAME O GERENTE",
                                       "Sem internet não dá pra conferir a baixa. O gerente libera na mão.", off=True)
        if uid not in pulseiras:
            self.ocupado = False
            return self._negar_na_tela(sentido, uid, "SEM SISTEMA", "CHAME O GERENTE",
                                       "Sem internet e a pulseira não está na lista guardada.", off=True)
        if uid in usados:
            self.ocupado = False
            return self._negar_na_tela(sentido, pulseiras[uid] or uid, "JA ENTROU", "HOJE",
                                       "Já entrou (conferido na lista guardada).", off=True)
        usados.add(uid)
        self.lista["usados"] = sorted(usados)
        try:
            gravar_json(LISTA, self.lista)
        except OSError:
            log.exception("não gravou a lista offline")
        self.fila_envio.por("/api/catraca/passagem", {**corpo, "offline": True, "lidaEm": agora_iso()})
        log.info("entrada SEM INTERNET liberada pela lista: %s", uid)
        self._liberar(sentido, pulseiras[uid] or uid, "BEM-VINDO", "SEM INTERNET",
                      "Entrada liberada pela lista guardada (sobe quando a internet voltar).",
                      corpo["leituraId"], offline=True, uid=uid)

    def _negar_na_tela(self, sentido, quem, l1, l2, msg, off=False):
        self._visor(l1, l2)
        self._luz("vermelha")
        self._bipe(440, 350)
        self._historico(sentido, quem, msg, "off" if off else "nao")
        self._repouso()

    def _liberar(self, sentido, quem, l1, l2, msg, leitura_id, offline, uid=None):
        """Catraca liberada: espera a pessoa girar. Desistiu → avisa o sistema (não gasta a passagem)."""
        self._visor(l1, l2)
        self._luz("verde")
        self._bipe(1200, 120)

        def girou():
            self._contar(1 if sentido == "entrada" else -1)
            self._historico(sentido, quem, msg, "off" if offline else "sim")
            self._avisar_giro(leitura_id, True)
            self.ocupado = False
            self._repouso()

        def desistiu():
            self._visor("TEMPO ESGOTADO", "PASSE DE NOVO")
            self._luz("vermelha")
            self._historico(sentido, quem, "Liberou, mas a pessoa não girou (não conta).", "off")
            self._avisar_giro(leitura_id, False)
            if offline and uid:
                usados = set(self.lista.get("usados") or [])
                usados.discard(uid)
                self.lista["usados"] = sorted(usados)
            self.ultima_leitura = ("", "", 0.0)
            self.ocupado = False
            self._repouso()

        if self.var_desiste.get():
            self.raiz.after(int(self.cfg.get("segundos_para_girar", 6)) * 1000, desistiu)
        else:
            self.raiz.after(500, lambda: self._girar(sentido, girou))

    def _avisar_giro(self, leitura_id, girou):
        # vai pela fila: se a internet caiu no meio, sobe depois e na ordem certa
        self.fila_envio.por("/api/catraca/girou", {"leituraId": leitura_id, "girou": girou})

    def liberar_gerente(self):
        if self.ocupado:
            return
        pin = simpledialog.askstring("Gerente", "PIN do gerente:", show="•", parent=self.raiz)
        if pin is None:
            return
        if pin != str(self.cfg.get("pin_gerente")):
            self._rodape("PIN do gerente errado.", VERMELHO)
            log.warning("PIN do gerente errado")
            return
        motivo = simpledialog.askstring("Gerente", "Motivo da liberação (fica registrado):", parent=self.raiz)
        if not motivo or len(motivo.strip()) < 3:
            self._rodape("Sem motivo, sem liberação.", AMARELO)
            return
        if not self.cfg.get("evento"):
            self._rodape("Escolha o evento primeiro.", AMARELO)
            return
        sentido = self.sentido.get()
        leitura_id = uuid.uuid4().hex
        self.fila_envio.por("/api/catraca/manual", {
            "leituraId": leitura_id, "sentido": sentido, "eventId": self.cfg["evento"], "motivo": motivo.strip(),
            "portao": self.cfg["portao"], "deviceId": "ponte-windows", "offline": not self.online,
            "lidaEm": agora_iso()})
        log.info("liberação manual (%s): %s", sentido, motivo)
        self.ocupado = True
        self._liberar(sentido, "Gerente", "LIBERADO", "PELO GERENTE", f"Na mão: {motivo.strip()}",
                      leitura_id, offline=not self.online)

    # ================================================================ balcão
    def balcao_ler(self, numero=None):
        uid = uid_limpo(numero if numero is not None else self.ent_balcao.get())
        self.ent_balcao.delete(0, "end")
        if not uid:
            return
        if not self.conectado:
            return self._aviso("Faça o login primeiro.", VERMELHO)
        self._aviso("Lendo...", AMARELO)
        self.bt_baixa.config(state="disabled")
        self._em_fundo(lambda: self._buscar_conta(uid), lambda res: self._mostrar_conta(uid, res))

    def _buscar_conta(self, uid):
        st, p = self.srv.chamar("GET", f"/api/comandas/pulseira/{urllib.parse.quote(uid)}")
        if st != 200 or not isinstance(p, dict):
            return ("erro", (p or {}).get("statusMessage") or f"Erro {st}")
        if p.get("tipo") != "em_uso" or not p.get("conta"):
            return ("sem_conta", p.get("tipo"))
        st, c = self.srv.chamar("GET", f"/api/comandas/conta/{p['conta']['id']}")
        if st != 200 or not isinstance(c, dict):
            return ("erro", (c or {}).get("statusMessage") or f"Erro {st}")
        return ("conta", c)

    def _limpar_balcao(self):
        self.balcao_conta = None
        self.consumo.delete(*self.consumo.get_children())
        self.lbl_totais.config(text="")
        self.lbl_falta.config(text="—")
        self.bt_baixa.config(state="disabled", text="Dar baixa")

    def _mostrar_conta(self, uid, res):
        self._limpar_balcao()
        if isinstance(res, SemRede):
            self._marcar_rede(False)
            self.lbl_cliente.config(text=f"Pulseira {uid}")
            return self._aviso("Sem internet: não dá pra ver nem dar baixa agora. Tente de novo em instantes.", VERMELHO)
        if isinstance(res, Exception):
            return self._aviso(f"Erro: {res}", VERMELHO)
        tipo, dado = res
        self.balcao_uid = uid
        if tipo == "erro":
            self.lbl_cliente.config(text=f"Pulseira {uid}")
            return self._aviso(dado, VERMELHO)
        if tipo == "sem_conta":
            self.lbl_cliente.config(text=f"Pulseira {uid}")
            textos = {
                "livre": "Sem comanda aberta. Se a baixa já foi dada, pode passar na catraca.",
                "nao_cadastrada": "Pulseira não cadastrada.",
                "bloqueada": "Pulseira bloqueada. Chame o gerente.",
                "descartada": "Pulseira descartada. Chame o gerente.",
            }
            return self._aviso(textos.get(dado, f"Pulseira: {dado}"), AMARELO)
        conta, itens = dado.get("conta", {}), dado.get("itens", [])
        self.balcao_conta = conta
        self.lbl_cliente.config(text=f"Comanda {conta.get('numero')} · {conta.get('nome')}  ({uid})")
        for i in itens:
            nome = i.get("nome", "")
            if i.get("cancelado"):
                self.consumo.insert("", "end", values=(f"{nome} (cancelado)", i.get("quantidade"), "—"),
                                    tags=("cancelado",))
            else:
                self.consumo.insert("", "end", values=(nome, i.get("quantidade"), reais(i.get("subtotalCents"))))
        falta = int(conta.get("faltaCents") or 0)
        self.lbl_totais.config(text=f"Consumo {reais(conta.get('totalCents'))}   ·   "
                                    f"Já pago {reais(conta.get('pagoCents'))}")
        self.lbl_falta.config(text=reais(falta) if falta else "Nada a pagar")
        self.bt_baixa.config(state="normal",
                             text=f"Receber {reais(falta)} e dar baixa" if falta else "Dar baixa (sem consumo)")
        self._troco()
        self._aviso("Confira o consumo com o cliente e dê baixa.", TEXTO)

    def _forma_mudou(self):
        if self.forma.get() == "dinheiro":
            self.frm_dinheiro.pack(fill="x", pady=(10, 0), before=self.bt_baixa)
            self.ent_recebido.focus_set()
        else:
            self.frm_dinheiro.pack_forget()
        self._troco()

    def _troco(self):
        falta = int((self.balcao_conta or {}).get("faltaCents") or 0)
        rec = cents_do_texto(self.ent_recebido.get())
        if self.forma.get() != "dinheiro" or rec is None:
            self.lbl_troco.config(text="", fg=TEXTO)
        elif rec < falta:
            self.lbl_troco.config(text=f"Faltam {reais(falta - rec)}", fg=VERMELHO)
        else:
            self.lbl_troco.config(text=f"Troco: {reais(rec - falta)}", fg=VERDE)

    def _aviso(self, texto, cor):
        fundo = {VERDE: "#1f5a35", VERMELHO: "#5a2424", AMARELO: "#5a4a1f"}.get(cor, FUNDO)
        self.lbl_aviso.config(text=texto, bg=fundo, fg="white" if fundo != FUNDO else cor)

    def dar_baixa(self):
        conta = self.balcao_conta
        if not conta:
            return
        falta = int(conta.get("faltaCents") or 0)
        forma = self.forma.get()
        pag = None
        if falta > 0:
            pag = {"forma": forma, "valorCents": falta}
            if forma == "dinheiro":
                rec = cents_do_texto(self.ent_recebido.get())
                if rec is None or rec < falta:
                    return self._aviso("Informe quanto o cliente deu em dinheiro (pelo menos o total).", VERMELHO)
                pag["recebidoCents"] = rec
        self.bt_baixa.config(state="disabled", text="Dando baixa...")
        cid, num = conta["id"], conta.get("numero")

        def trabalho():
            # confere de novo antes de receber: alguém pode ter lançado algo no bar agora
            st, c = self.srv.chamar("GET", f"/api/comandas/conta/{cid}")
            atual = (c or {}).get("conta", {}) if st == 200 else {}
            if atual.get("situacao") != "aberta":
                return ("ja_baixada", atual.get("situacao"))
            if int(atual.get("faltaCents") or 0) != falta:
                return ("mudou", None)
            try:
                st, r = self.srv.chamar("POST", f"/api/comandas/conta/{cid}/pagar",
                                        {"pagamentos": [pag] if pag else [], "fechar": True}, timeout=10)
            except SemRede:
                # a resposta pode ter se perdido depois de gravar: confere antes de dizer que falhou
                time.sleep(1)
                st2, c2 = self.srv.chamar("GET", f"/api/comandas/conta/{cid}")
                if st2 == 200 and (c2 or {}).get("conta", {}).get("situacao") != "aberta":
                    return ("ok", None)
                raise
            if st == 200:
                return ("ok", None)
            return ("erro", (r or {}).get("statusMessage") or f"Erro {st}")

        def depois(res):
            if isinstance(res, SemRede):
                self._marcar_rede(False)
                self.bt_baixa.config(state="normal", text="Tentar de novo")
                return self._aviso("Sem internet: a baixa NÃO foi dada. Tente de novo.", VERMELHO)
            if isinstance(res, Exception):
                self.bt_baixa.config(state="normal", text="Tentar de novo")
                return self._aviso(f"Erro: {res}. A baixa não foi confirmada.", VERMELHO)
            tipo, dado = res
            if tipo == "mudou":
                self._aviso("O consumo mudou agora (lançaram algo no bar). Lendo de novo...", AMARELO)
                return self.balcao_ler(self.balcao_uid)
            if tipo == "ja_baixada":
                self._limpar_balcao()
                return self._aviso(f"Esta comanda já estava fechada ({dado}). Pode passar na catraca.", VERDE)
            if tipo == "erro":
                self.bt_baixa.config(state="normal", text="Tentar de novo")
                return self._aviso(f"Não deu baixa: {dado}", VERMELHO)
            troco = ""
            if pag and pag.get("recebidoCents") is not None:
                troco = f" Troco: {reais(pag['recebidoCents'] - falta)}."
            log.info("baixa comanda %s (%s %s)", num, forma if pag else "sem consumo", falta)
            self._historico("balcao", conta.get("nome"), f"Baixa da comanda {num}: "
                            f"{reais(falta) + ' no ' + dict(FORMAS)[forma] if pag else 'sem consumo'}", "sim")
            self._limpar_balcao()
            self.ent_recebido.delete(0, "end")
            self._aviso(f"BAIXA DADA na comanda {num}.{troco}\nPode passar na catraca para sair.", VERDE)
            self.ent_balcao.focus_set()
        self._em_fundo(trabalho, depois)

    def lancar(self):
        conta, i = self.balcao_conta, self.cmb_item.current()
        if not conta:
            return self._aviso("Leia uma pulseira com comanda aberta primeiro.", AMARELO)
        if i < 0 or not self.cardapio.get("pontos"):
            return self._aviso("O cardápio do teste está vazio.", AMARELO)
        try:
            qtd = max(1, min(20, int(self.spn_qtd.get())))
        except ValueError:
            qtd = 1
        pedido = {"idLocal": str(uuid.uuid4()), "uid": self.balcao_uid, "pontoId": self.cardapio["pontos"][0]["id"],
                  "cliente": "simulador", "itens": [{"itemId": self.itens[i]["id"], "quantidade": qtd}]}

        def depois(res):
            if isinstance(res, Exception):
                return self._aviso("Sem resposta do sistema. O item não foi lançado.", VERMELHO)
            st, r = res
            item = ((r or {}).get("resultados") or [{}])[0]
            if st != 200 or not item.get("ok"):
                return self._aviso(f"Não lançou: {item.get('mensagem') or (r or {}).get('statusMessage') or st}",
                                   VERMELHO)
            self.balcao_ler(self.balcao_uid)
        self._em_fundo(lambda: self.srv.chamar("POST", "/api/comandas/pedidos", {"pedidos": [pedido]}), depois)

    # ================================================================ zerar (só no teste)
    def zerar(self):
        """Recria os dados de TESTE: entradas, comandas e pulseiras voltam ao começo."""
        if self.ocupado:
            return
        if "localhost" not in self.cfg["servidor"] and "127.0.0.1" not in self.cfg["servidor"]:
            return self._rodape("Zerar só funciona no sistema de teste do computador.", VERMELHO)
        self.ocupado = True
        self.btn_zerar.config(state="disabled", text="Zerando...")
        self._visor("ZERANDO", "AGUARDE")

        def trabalho():
            ops = Path.home() / "fazendapark-ops" / "banco-local"
            env = dict(os.environ, NODE_PATH=str(Path.home() / "fazendapark-comandas" / "node_modules"))
            r = subprocess.run([shutil.which("node") or "node", "dados-catraca.mjs"], cwd=ops, env=env,
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if r.returncode != 0:
                linhas = (r.stderr or r.stdout or "falhou").strip().splitlines()
                raise RuntimeError(linhas[-1] if linhas else "falhou")
            return True

        def depois(res):
            self.ocupado = False
            self.btn_zerar.config(state="normal", text="Zerar histórico")
            if isinstance(res, Exception):
                self._visor("ERRO AO ZERAR", "")
                self._luz("vermelha")
                self._rodape(f"Não deu pra zerar: {res}", VERMELHO)
                return self._repouso(4000)
            self.fila_envio.limpar()
            self.lista["usados"] = []
            try:
                gravar_json(LISTA, self.lista)
            except OSError:
                pass
            threading.Thread(target=self._baixar_lista, daemon=True).start()
            self.hist.delete(*self.hist.get_children())
            self.dentro = 0
            self._contar(0)
            self._limpar_balcao()
            self.lbl_cliente.config(text="Nenhuma pulseira lida.")
            self._aviso("", TEXTO)
            self._rodape("Histórico zerado. Todas as pulseiras voltaram ao começo.", VERDE)
            self._visor("HISTORICO", "ZERADO")
            self._luz("verde")
            self._repouso()
        self._em_fundo(trabalho, depois)


if __name__ == "__main__":
    raiz = tk.Tk()
    App(raiz)
    raiz.mainloop()
