"""
Ponte Conquista Park — o programa oficial do computador da portaria.

Liga as catracas Topdata (Fit 4) ao sistema de ingressos. Fica aberto o evento inteiro:
  - mostra cada catraca (conectada ou não), a última passagem e a internet;
  - o gerente libera na mão com PIN e motivo (fica registrado no sistema);
  - abre sozinho com o Windows e entra sozinho (a senha fica guardada cifrada pelo Windows);
  - só abre uma vez por computador (duas pontes brigariam pela porta das catracas).

config.json ao lado (modelo em config.exemplo.json). "modo": "topdata" usa a EasyInner.dll;
"simulado" usa catracas de mentira na própria tela (para treinar e testar sem o aparelho).
"""
import base64
import ctypes
import ctypes.wintypes as wt
import logging
import queue
import socket
import sys
import threading
import tkinter as tk
from logging.handlers import RotatingFileHandler
from pathlib import Path
from tkinter import messagebox, simpledialog, ttk

PASTA = Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
sys.path.insert(0, str(PASTA))
from nucleo import VERSAO, Ponte, gravar_json, ip_deste_computador, ler_json  # noqa: E402
from diario import DiarioRemoto, evento_do_dia  # noqa: E402
import topdata  # noqa: E402

CONFIG = PASTA / "config.json"
PORTA_UNICA = 47913
SISTEMA_PADRAO = "https://www.conquistapark.com.br"  # o sistema no ar: ninguém precisa digitar

log = logging.getLogger("ponte")
log.setLevel(logging.INFO)
_h = RotatingFileHandler(PASTA / "ponte.log", maxBytes=2_000_000, backupCount=5, encoding="utf-8")
_h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s"))
log.addHandler(_h)

FUNDO, CARTAO, TXT, APAGADO = "#1f2328", "#2b3036", "#e6e9ec", "#9aa3ab"
VERDE, VERMELHO, AMARELO, AZUL = "#2fbf61", "#e04848", "#e0a848", "#5aa9e6"


# ==================================================================== senha guardada (DPAPI do Windows)
class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi(dado: bytes, cifrar: bool) -> bytes:
    entrada = _Blob(len(dado), ctypes.cast(ctypes.create_string_buffer(dado, len(dado)), ctypes.POINTER(ctypes.c_char)))
    saida = _Blob()
    fn = ctypes.windll.crypt32.CryptProtectData if cifrar else ctypes.windll.crypt32.CryptUnprotectData
    if not fn(ctypes.byref(entrada), None, None, None, None, 0, ctypes.byref(saida)):
        raise OSError("DPAPI falhou")
    try:
        return ctypes.string_at(saida.pbData, saida.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(saida.pbData)


def guardar_senha(senha):
    return base64.b64encode(_dpapi(senha.encode(), True)).decode()


def ler_senha(guardada):
    try:
        return _dpapi(base64.b64decode(guardada), False).decode() if guardada else ""
    except Exception:
        return ""


# ==================================================================== tela
class App:
    def __init__(self, raiz):
        self.raiz = raiz
        self.cfg = ler_json(CONFIG, None) or ler_json(PASTA / "config.exemplo.json", {})
        if not str(self.cfg.get("servidor", "")).startswith(("http://", "https://")) or "SEU-SISTEMA" in self.cfg.get("servidor", ""):
            self.cfg["servidor"] = SISTEMA_PADRAO
        if not self.cfg.get("computador") or self.cfg.get("computador") == "portaria":
            self.cfg["computador"] = f"portaria-{socket.gethostname()}"[:80]
        self.simulado = self.cfg.get("modo", "simulado") != "topdata"
        self.ponte = Ponte(PASTA, self.cfg)
        self.motor = None
        self.dll = None
        self.eventos = []
        self.fila_tela = queue.Queue()
        self.ponte.ao_mudar = lambda: self.fila_tela.put((self._status, ()))
        # diário remoto: tudo o que vai para o ponte.log também sobe para a tela Catraca do painel
        self.diario = DiarioRemoto(PASTA)
        log.addHandler(self.diario)
        self.ponte.diario = self.diario
        self.ponte.ao_comando = self._comando_do_painel
        self.ponte.ao_trocar_evento = lambda ev: self.fila_tela.put((self._evento_trocado, (ev,)))
        log.info("programa aberto (versão %s, %s, IP %s)", VERSAO,
                 "SIMULADO" if self.cfg.get("modo", "simulado") != "topdata" else "catracas de verdade",
                 ip_deste_computador(), extra={"tipo": "inicio", "dados": {"computador": self.cfg["computador"]}})

        raiz.title("Ponte Conquista Park — catracas" + ("  [SIMULADO]" if self.simulado else ""))
        raiz.configure(bg=FUNDO)
        raiz.geometry("980x700")
        raiz.minsize(860, 600)
        raiz.protocol("WM_DELETE_WINDOW", self._fechar)
        raiz.report_callback_exception = lambda *a: log.error("erro na tela", exc_info=a)
        st = ttk.Style()
        st.theme_use("clam")
        st.configure(".", background=FUNDO, foreground=TXT, fieldbackground="#15181c")
        st.configure("TButton", padding=6)
        st.configure("Treeview", background="#15181c", foreground=TXT, rowheight=22)
        st.map("TCombobox", fieldbackground=[("readonly", "#15181c")], foreground=[("readonly", TXT)],
               selectbackground=[("readonly", "#15181c")], selectforeground=[("readonly", TXT)])

        self._montar()
        self.raiz.after(50, self._bombear)
        self._status()
        self._montar_motor()
        if self.cfg.get("email") and self.cfg.get("senha_guardada"):
            self.raiz.after(300, self.conectar)

    # ---------------------------------------------------------------- montagem
    def _montar(self):
        topo = tk.Frame(self.raiz, bg=FUNDO)
        topo.pack(fill="x", padx=12, pady=(10, 4))
        tk.Label(topo, text="Sistema", bg=FUNDO, fg=APAGADO).grid(row=0, column=0, sticky="w")
        self.ent_srv = ttk.Entry(topo, width=34)
        self.ent_srv.insert(0, self.cfg.get("servidor", ""))
        self.ent_srv.grid(row=1, column=0, padx=(0, 8))
        tk.Label(topo, text="Login da portaria", bg=FUNDO, fg=APAGADO).grid(row=0, column=1, sticky="w")
        self.ent_email = ttk.Entry(topo, width=28)
        self.ent_email.insert(0, self.cfg.get("email", ""))
        self.ent_email.grid(row=1, column=1, padx=(0, 8))
        tk.Label(topo, text="Senha", bg=FUNDO, fg=APAGADO).grid(row=0, column=2, sticky="w")
        self.ent_senha = ttk.Entry(topo, width=14, show="•")
        self.ent_senha.insert(0, ler_senha(self.cfg.get("senha_guardada")))
        self.ent_senha.grid(row=1, column=2, padx=(0, 8))
        self.bt_con = ttk.Button(topo, text="Conectar", command=self.conectar)
        self.bt_con.grid(row=1, column=3, padx=(0, 12))
        tk.Label(topo, text="Evento", bg=FUNDO, fg=APAGADO).grid(row=0, column=4, sticky="w")
        self.cmb = ttk.Combobox(topo, width=30, state="readonly")
        self.cmb.grid(row=1, column=4)
        self.cmb.bind("<<ComboboxSelected>>", lambda e: self._evento())

        self.area = tk.Frame(self.raiz, bg=FUNDO)
        self.area.pack(fill="x", padx=12, pady=8)
        self.cards = {}

        tk.Label(self.raiz, text="Passagens e avisos", bg=FUNDO, fg=APAGADO).pack(anchor="w", padx=12)
        self.hist = ttk.Treeview(self.raiz, columns=("hora", "catraca", "oque"), show="headings", height=10)
        for col, txt, w in (("hora", "Hora", 80), ("catraca", "Catraca", 150), ("oque", "O que aconteceu", 680)):
            self.hist.heading(col, text=txt)
            self.hist.column(col, width=w, anchor="w")
        for tag, cor in (("sim", VERDE), ("nao", VERMELHO), ("off", AMARELO), ("erro", VERMELHO), ("ok", AZUL)):
            self.hist.tag_configure(tag, foreground=cor)
        self.hist.pack(fill="both", expand=True, padx=12, pady=(2, 6))

        rod = tk.Frame(self.raiz, bg=CARTAO)
        rod.pack(fill="x", side="bottom")
        self.lb_rede = tk.Label(rod, text="", bg=CARTAO, fg=TXT, anchor="w")
        self.lb_rede.pack(side="left", padx=10, pady=6)
        self.lb_msg = tk.Label(rod, text="", bg=CARTAO, fg=APAGADO, anchor="e")
        self.lb_msg.pack(side="right", padx=10)
        if self.simulado:
            self.var_queda = tk.BooleanVar()
            ttk.Checkbutton(rod, text="Simular queda de internet", variable=self.var_queda,
                            command=lambda: setattr(self.ponte.srv, "simular_queda", self.var_queda.get())
                            ).pack(side="right", padx=10)

    def _card(self, c):
        f = tk.Frame(self.area, bg=CARTAO, padx=12, pady=10)
        f.pack(side="left", fill="both", expand=True, padx=(0, 10))
        cab = tk.Frame(f, bg=CARTAO)
        cab.pack(fill="x")
        luz = tk.Label(cab, text="●", bg=CARTAO, fg=VERMELHO, font=("Segoe UI", 14))
        luz.pack(side="left")
        tk.Label(cab, text=f"{c.nome}", bg=CARTAO, fg=TXT, font=("Segoe UI", 12, "bold")).pack(side="left", padx=6)
        tk.Label(cab, text=f"Inner {c.inner} · {c.sentido}", bg=CARTAO, fg=APAGADO).pack(side="right")
        visor = tk.Label(f, text="", bg="#9fc23c", fg="#1d2a07", font=("Consolas", 13, "bold"),
                         width=17, height=2, justify="left", anchor="w", padx=6)
        visor.pack(fill="x", pady=8)
        estado = tk.Label(f, text="", bg=CARTAO, fg=APAGADO, anchor="w")
        estado.pack(fill="x")
        ttk.Button(f, text="Liberar na mão (gerente)", command=lambda: self.gerente(c)).pack(fill="x", pady=(8, 0))
        w = {"luz": luz, "visor": visor, "estado": estado}
        if self.simulado:  # catraca de mentira: aproximar pulseira, desistir, soltar o cabo
            s = tk.Frame(f, bg=CARTAO)
            s.pack(fill="x", pady=(8, 0))
            ent = ttk.Entry(s, width=14)
            ent.pack(side="left")
            sentido = "entrada" if c.sentido != "saida" else "saida"
            compl = topdata.COMPL_ENTRADA if sentido == "entrada" else topdata.COMPL_SAIDA
            acao = lambda e=None: (self.dll.aproximar(c.inner, ent.get().strip(), compl), ent.delete(0, "end"))
            ent.bind("<Return>", acao)
            ttk.Button(s, text="Aproximar", command=acao).pack(side="left", padx=4)
            v_des, v_cabo = tk.BooleanVar(), tk.BooleanVar()
            ttk.Checkbutton(f, text="A próxima pessoa desiste (não gira)", variable=v_des,
                            command=lambda: self.dll.desistir.__setitem__(c.inner, v_des.get())).pack(anchor="w")
            ttk.Checkbutton(f, text="Cabo solto", variable=v_cabo,
                            command=lambda: self.dll.ligar(c.inner, not v_cabo.get())).pack(anchor="w")
            w["desiste"] = v_des
        self.cards[c.inner] = w

    # ---------------------------------------------------------------- motor
    def _montar_motor(self):
        try:
            if self.simulado:
                self.dll = topdata.EasyInnerFalsa(segundos_giro=1.2)
                for c in self.cfg.get("catracas", []):
                    self.dll.ligar(int(c["inner"]))
            else:
                self.dll = topdata.EasyInner(PASTA / self.cfg.get("dll", "EasyInner.dll"))
        except topdata.ErroDll as e:
            messagebox.showerror("Kit da Topdata", str(e))
            self._aviso(None, str(e), "erro")
            return
        self.motor = topdata.Motor(self.dll, self.ponte, self.cfg,
                                   ao_evento=lambda c, t, tipo: self.fila_tela.put((self._aviso, (c, t, tipo))))
        for c in self.motor.catracas:
            self._card(c)
        self.ponte.estado_catracas = self.motor.estado_das_catracas
        self.motor.start()
        self.ponte.iniciar_sincronizacao()

    # ---------------------------------------------------------------- ações
    def conectar(self):
        base, email, senha = self.ent_srv.get().strip(), self.ent_email.get().strip(), self.ent_senha.get()
        if not base.startswith(("http://", "https://")):
            return self._msg("O endereço do sistema precisa começar com https://", VERMELHO)
        self.bt_con.config(state="disabled")
        self._msg("Conectando...", AMARELO)

        def trabalho():
            try:
                return self.ponte.conectar(base, email, senha)
            except Exception as e:
                return e
        threading.Thread(target=lambda: self.fila_tela.put((self._conectou, (trabalho(), base, email, senha))),
                         daemon=True).start()

    def _conectou(self, res, base, email, senha):
        self.bt_con.config(state="normal")
        if isinstance(res, Exception):
            return self._msg("O sistema não respondeu. Confira o endereço e a internet.", VERMELHO)
        if isinstance(res, str):
            return self._msg(res, VERMELHO)
        self.eventos = res
        self.cmb["values"] = [e["nome"] for e in res]
        if not res:
            return self._msg("Conectado, mas não há evento hoje nem nos próximos dias.", AMARELO)
        ev = evento_do_dia(res, self.cfg.get("evento")) or res[0]
        self.cmb.current(next(n for n, e in enumerate(res) if e["id"] == ev["id"]))
        self.cfg.update(servidor=base, email=email)
        try:
            self.cfg["senha_guardada"] = guardar_senha(senha)
        except OSError:
            log.exception("não guardou a senha")
        self._evento()

    def _evento(self):
        i = self.cmb.current()
        if i < 0:
            return
        ev = self.eventos[i]
        self.ponte.escolher_evento(ev["id"])
        try:
            gravar_json(CONFIG, self.cfg)
        except OSError:
            log.exception("não gravou config.json")
        self._msg(f"Conectado · {ev['nome']}", VERDE)
        threading.Thread(target=self.ponte.baixar_lista, daemon=True).start()

    def _evento_trocado(self, ev):
        """A ponte trocou sozinha (virou o dia ou começou outro evento)."""
        self.eventos = self.ponte.eventos
        self.cmb["values"] = [e["nome"] for e in self.eventos]
        i = next((n for n, e in enumerate(self.eventos) if e["id"] == ev["id"]), -1)
        if i >= 0:
            self.cmb.current(i)
        self.cfg["evento"] = ev["id"]
        try:
            gravar_json(CONFIG, self.cfg)
        except OSError:
            log.exception("não gravou config.json")
        self._msg(f"Conectado · {ev['nome']} (escolhido sozinho)", VERDE)

    def _comando_do_painel(self, comando):
        if comando == "reconectar" and self.motor:
            self.motor.reconectar_todas("pedido do painel")
        else:
            log.warning("pedido do painel desconhecido: %s", comando, extra={"tipo": "comando_remoto"})

    def gerente(self, c):
        pin = simpledialog.askstring("Gerente", f"PIN do gerente para liberar a {c.nome}:", show="•", parent=self.raiz)
        if pin is None:
            return
        if pin != str(self.cfg.get("pin_gerente", "")):
            return messagebox.showwarning("Gerente", "PIN errado.", parent=self.raiz)
        motivo = simpledialog.askstring("Gerente", "Motivo da liberação (fica registrado):", parent=self.raiz)
        if not motivo or len(motivo.strip()) < 3:
            return messagebox.showwarning("Gerente", "Escreva o motivo (pelo menos 3 letras).", parent=self.raiz)
        sentido = c.sentido if c.sentido in ("entrada", "saida") else (
            "entrada" if messagebox.askyesno("Gerente", "Liberar para ENTRAR? (Não = sair)", parent=self.raiz) else "saida")
        c.pedir_manual(sentido, motivo.strip())

    # ---------------------------------------------------------------- tela
    def _bombear(self):
        try:
            while True:
                fn, args = self.fila_tela.get_nowait()
                fn(*args)
        except queue.Empty:
            pass
        if self.motor:
            for c in self.motor.catracas:
                w = self.cards.get(c.inner)
                if not w:
                    continue
                w["luz"].config(fg=VERDE if c.conectada else VERMELHO)
                msg = self.dll.mensagens.get(c.inner) if self.simulado and c.estado in ("AVISO", "CONFERINDO_GIRO") \
                    else (self.dll.padrao.get(c.inner) if self.simulado else None)
                if msg:
                    w["visor"].config(text=msg[:16] + "\n" + msg[16:32])
                elif not self.simulado:
                    w["visor"].config(text=(c.ultima[:16] + "\n" + c.ultima[16:32]) if c.ultima else "")
                w["estado"].config(text=("Conectada · " if c.conectada else "Desconectada · ") + c.estado.lower())
        self.raiz.after(150, self._bombear)

    def _aviso(self, c, texto, tipo):
        from datetime import datetime
        self.hist.insert("", 0, values=(datetime.now().strftime("%H:%M:%S"), c.nome if c else "ponte", texto),
                         tags=(tipo,))
        for x in self.hist.get_children()[300:]:
            self.hist.delete(x)

    def _status(self):
        p = self.ponte
        pend = len(p.fila)
        lista = len((p.lista or {}).get("pulseiras") or {})
        if not p.conectado:
            t, cor = "● Desconectado do sistema", VERMELHO
        elif p.online:
            t, cor = "● Internet ok", VERDE
        else:
            t, cor = "● SEM INTERNET — entrada pela lista guardada, saída só com o gerente", AMARELO
        extra = f"   ·   {pend} guardada(s) para subir" if pend else ""
        self.lb_rede.config(text=f"{t}{extra}   ·   lista: {lista} pulseira(s)", fg=cor)

    def _msg(self, texto, cor=APAGADO):
        self.lb_msg.config(text=texto, fg=cor)

    def _fechar(self):
        if messagebox.askyesno("Fechar a ponte", "Fechando, as catracas param de liberar. Fechar mesmo?",
                               parent=self.raiz):
            log.warning("programa fechado pelo operador", extra={"tipo": "fim"})
            try:
                self.ponte.enviar_diario()  # avisa o painel antes de sair
            except Exception:
                pass
            self.diario.gravar(forcar=True)
            if self.motor:
                self.motor.parar()
            self.ponte.parar()
            self.raiz.after(300, self.raiz.destroy)


def main():
    trava = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        trava.bind(("127.0.0.1", PORTA_UNICA))
    except OSError:
        r = tk.Tk()
        r.withdraw()
        messagebox.showinfo("Ponte Conquista Park", "A ponte já está aberta neste computador.")
        return
    raiz = tk.Tk()
    App(raiz)
    raiz.mainloop()
    trava.close()


if __name__ == "__main__":
    main()
