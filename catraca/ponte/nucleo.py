"""
Núcleo da ponte da catraca: a conversa com o sistema, sem tela e sem catraca.

Quem decide é o sistema (POST /api/catraca/passagem). Aqui fica só o que precisa estar no
computador da portaria para o portão não parar:

  - cada leitura ganha um id; se a rede engasga, reenvia o MESMO id (o sistema não conta duas vezes);
  - sem internet, a ENTRADA segue pela lista guardada (quem podia entrar), uma vez por pulseira;
    a SAÍDA não abre sozinha (não dá pra saber se houve baixa): só o gerente, com motivo;
  - tudo que aconteceu sem internet fica em disco (pendentes.json) e sobe na ordem quando ela volta;
  - login vencido renova sozinho.

Usado pela ponte oficial (ponte.pyw + topdata.py) e pelos testes. Só biblioteca padrão.
"""
import json
import logging
import os
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import socket
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.cookiejar import CookieJar
from pathlib import Path

VERSAO = "1.1.0"
log = logging.getLogger("ponte")

from diario import evento_do_dia  # noqa: E402


def ip_deste_computador():
    """IP da rede local (o que vai no menu da catraca). Não manda nada para fora."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


# ==================================================================== utilidades
def ler_json(caminho, padrao):
    try:
        return json.loads(Path(caminho).read_text(encoding="utf-8"))
    except Exception:
        return padrao


def gravar_json(caminho, dado):
    """Grava num temporário e troca: queda de energia no meio não corrompe o arquivo."""
    caminho = Path(caminho)
    tmp = caminho.with_suffix(caminho.suffix + ".tmp")
    tmp.write_text(json.dumps(dado, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, caminho)


def agora_iso():
    return datetime.now(timezone.utc).isoformat()


def linha16(texto):
    """Uma linha do visor da Fit 4: 16 caracteres, maiúsculo, sem acento."""
    t = unicodedata.normalize("NFKD", str(texto or "")).encode("ascii", "ignore").decode()
    return t.upper()[:16]


def uid_limpo(texto, digitos=0, formato="decimal"):
    """Deixa o número da pulseira igual ao que o sistema guarda: 10 dígitos decimais dos 4
    primeiros bytes do UID (o mesmo do leitor USB do caixa e do NFC do tablet).

    `formato` diz como a catraca entrega (ajuste de bancada, no config.json):
      decimal            já vem no formato do sistema (só corta os zeros à esquerda: `digitos`)
      decimal_invertido  vem decimal, mas com os bytes na ordem contrária
      hex / hex_invertido vem em hexadecimal (ex.: 77819206)
    """
    u = "".join(ch for ch in str(texto or "") if ch.isalnum())[:40]
    formato = (formato or "decimal").lower()
    try:
        if formato in ("hex", "hex_invertido") and u:
            b = bytes.fromhex(u[:8].rjust(8, "0"))
            return str(int.from_bytes(b[::-1] if formato == "hex_invertido" else b, "big")).zfill(10)
        if formato == "decimal_invertido" and u.isdigit():
            b = (int(u) & 0xFFFFFFFF).to_bytes(4, "big")
            return str(int.from_bytes(b[::-1], "big")).zfill(10)
    except ValueError:
        return ""
    if digitos and u.isdigit() and len(u) > digitos:
        u = u[-digitos:]
    return u


class SemRede(Exception):
    """O servidor não respondeu (cabo, internet, servidor fora)."""


# ==================================================================== conversa com o sistema
class Servidor:
    """Fala com o sistema. Guarda o login e renova sozinho se vencer."""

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
        """(status, json). Sem rede: levanta SemRede. Login vencido: renova e repete uma vez."""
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

    def __init__(self, arquivo):
        self.arquivo = Path(arquivo)
        self._trava = threading.Lock()
        self.itens = ler_json(self.arquivo, [])
        if not isinstance(self.itens, list):
            self.itens = []

    def __len__(self):
        with self._trava:
            return len(self.itens)

    def por(self, caminho, corpo):
        with self._trava:
            self.itens.append({"caminho": caminho, "corpo": corpo, "tentativas": 0})
            gravar_json(self.arquivo, self.itens)

    def primeiro(self):
        with self._trava:
            return self.itens[0] if self.itens else None

    def tirar_primeiro(self):
        with self._trava:
            if self.itens:
                self.itens.pop(0)
                gravar_json(self.arquivo, self.itens)

    def marcar_tentativa(self):
        with self._trava:
            if self.itens:
                self.itens[0]["tentativas"] = self.itens[0].get("tentativas", 0) + 1
                gravar_json(self.arquivo, self.itens)


# ==================================================================== a decisão
@dataclass
class Decisao:
    liberar: bool
    sentido: str            # 'entrada' | 'saida'
    l1: str                 # visor, linha 1
    l2: str                 # visor, linha 2
    mensagem: str
    leitura_id: str
    uid: str
    nome: str = ""
    offline: bool = False
    extra: dict = field(default_factory=dict)


class Ponte:
    """O cérebro do computador da portaria. Seguro para várias catracas ao mesmo tempo."""

    def __init__(self, pasta, cfg):
        self.pasta = Path(pasta)
        self.cfg = cfg
        self.srv = Servidor()
        self.fila = Fila(self.pasta / "pendentes.json")
        self._lista_arq = self.pasta / "lista-offline.json"
        self.lista = ler_json(self._lista_arq, {})
        if not isinstance(self.lista, dict):
            self.lista = {}
        self._trava_lista = threading.Lock()
        self.conectado = False
        self.online = False
        self.ao_mudar = lambda: None   # a tela se pendura aqui
        self._parar = threading.Event()
        # diário remoto (tela Catraca do painel): quem monta a ponte pendura aqui
        self.diario = None                       # diario.DiarioRemoto
        self.estado_catracas = lambda: []        # o motor diz como está cada catraca
        self.ao_comando = lambda comando: None   # pedido do painel que a tela/motor resolve
        self.ao_trocar_evento = lambda ev: None  # a tela atualiza a escolha
        self.eventos = []
        self.evento_nome = ""

    # ---------------------------------------------------------------- login e evento
    def conectar(self, base, email, senha):
        """Entra e devolve os eventos que a catraca pode atender. Erro → str explicando."""
        st, _ = self.srv.entrar(base, email, senha)
        if st != 200:
            return "E-mail ou senha não aceitos pelo sistema."
        st, evs = self.srv.chamar("GET", "/api/catraca/eventos")
        if st == 403:
            return "Esse login não tem acesso à catraca (precisa do papel Portaria)."
        if st != 200 or not isinstance(evs, list):
            return f"O sistema não devolveu os eventos (erro {st})."
        self.conectado = True
        self.eventos = evs
        self._marcar(True)
        log.info("conectou ao sistema %s como %s", self.srv.base, email,
                 extra={"tipo": "login", "dados": {"eventos": len(evs)}})
        return evs

    def escolher_evento(self, event_id):
        ev = next((e for e in self.eventos if e.get("id") == event_id), None)
        nome = (ev or {}).get("nome") or ""
        if event_id != self.cfg.get("evento") or nome != self.evento_nome:
            log.info("evento da catraca: %s", nome or event_id, extra={"tipo": "evento", "dados": {"id": event_id}})
        self.evento_nome = nome
        with self._trava_lista:
            if self.lista.get("eventId") != event_id:
                self.lista = {"eventId": event_id, "geradaEm": None, "pulseiras": {}, "usados": []}
        self.cfg["evento"] = event_id

    # ---------------------------------------------------------------- leitura
    def decidir(self, uid, sentido, portao, device_id):
        """Pergunta ao sistema. Sem internet, decide pela lista guardada. Nunca levanta exceção."""
        uid = uid_limpo(uid, int(self.cfg.get("digitos_uid") or 0), self.cfg.get("formato_uid") or "decimal")
        leitura_id = uuid.uuid4().hex
        ev = self.cfg.get("evento")
        if not uid:
            return Decisao(False, sentido, "LEITURA FALHOU", "APROXIME DE NOVO", "Leitura vazia.", leitura_id, uid)
        if not self.conectado or not ev:
            return Decisao(False, sentido, "SEM CONEXAO", "CHAME O GERENTE",
                           "A ponte não está conectada ao sistema.", leitura_id, uid)
        corpo = {"leituraId": leitura_id, "uid": uid, "sentido": sentido, "eventId": ev,
                 "portao": portao, "deviceId": device_id}
        try:
            res = None
            for tentativa in range(2):  # mesma leitura: o sistema não conta duas vezes
                try:
                    res = self.srv.chamar("POST", "/api/catraca/passagem", corpo, timeout=4)
                    break
                except SemRede:
                    if tentativa == 1:
                        raise
                    time.sleep(0.4)
        except SemRede:
            self._marcar(False)
            return self._sem_internet(uid, sentido, corpo)
        except Exception as e:  # nunca derruba a catraca
            log.exception("erro inesperado na leitura %s", leitura_id)
            return Decisao(False, sentido, "ERRO NA PONTE", "CHAME O GERENTE", f"Erro: {e}", leitura_id, uid)
        self._marcar(True)
        st, r = res
        if st != 200 or not isinstance(r, dict) or "acao" not in r:
            msg = (r or {}).get("statusMessage") or (r or {}).get("message") or f"Erro {st}"
            log.error("sistema respondeu %s na leitura %s: %s", st, leitura_id, msg)
            return Decisao(False, sentido, "ERRO NO SISTEMA", "CHAME O GERENTE", msg, leitura_id, uid)
        d = list(r.get("display") or []) + ["", ""]
        log.info("%s %s: %s", "liberou" if r["acao"] != "negar" else "negou", uid, r.get("mensagem", ""),
                 extra={"tipo": "decisao", "catraca": portao,
                        "dados": {"uid": uid, "sentido": sentido, "acao": r["acao"], "motivo": r.get("motivo"),
                                  "visor": d[:2], "nome": r.get("nome"), "leituraId": leitura_id,
                                  "repetida": r.get("repetida")}})
        return Decisao(r["acao"] != "negar", sentido, linha16(d[0]), linha16(d[1]), r.get("mensagem", ""),
                       leitura_id, uid, nome=r.get("nome") or "", extra=r)

    def _sem_internet(self, uid, sentido, corpo):
        """Entrada pela lista guardada, uma vez por pulseira; saída só com o gerente."""
        lid = corpo["leituraId"]
        if sentido == "saida":
            return Decisao(False, sentido, "SEM SISTEMA", "CHAME O GERENTE",
                           "Sem internet não dá pra conferir a baixa. O gerente libera na mão.", lid, uid, offline=True)
        with self._trava_lista:
            lista = self.lista if self.lista.get("eventId") == self.cfg.get("evento") else {}
            pulseiras = lista.get("pulseiras") or {}
            usados = set(lista.get("usados") or [])
            if uid not in pulseiras:
                return Decisao(False, sentido, "SEM SISTEMA", "CHAME O GERENTE",
                               "Sem internet e a pulseira não está na lista guardada.", lid, uid, offline=True)
            if uid in usados:
                return Decisao(False, sentido, "JA ENTROU", "HOJE", "Já entrou (lista guardada).",
                               lid, uid, nome=pulseiras[uid], offline=True)
            usados.add(uid)
            self.lista["usados"] = sorted(usados)
            self._gravar_lista()
        self.fila.por("/api/catraca/passagem", {**corpo, "offline": True, "lidaEm": agora_iso()})
        log.info("entrada SEM INTERNET liberada pela lista: %s", uid)
        self.ao_mudar()
        return Decisao(True, sentido, "BEM-VINDO", "SEM INTERNET",
                       "Entrada pela lista guardada (sobe quando a internet voltar).",
                       lid, uid, nome=pulseiras[uid], offline=True)

    def girou(self, decisao, girou):
        """A catraca contou o giro (ou o tempo acabou). Vai pela fila: sobe na ordem certa."""
        self.fila.por("/api/catraca/girou", {"leituraId": decisao.leitura_id, "girou": bool(girou)})
        if not girou and decisao.offline:  # desistiu sem internet: devolve a vez da pulseira
            with self._trava_lista:
                usados = set(self.lista.get("usados") or [])
                usados.discard(decisao.uid)
                self.lista["usados"] = sorted(usados)
                self._gravar_lista()
        self.ao_mudar()

    def manual(self, sentido, motivo, portao, device_id, uid=None):
        """Liberação do gerente. Funciona sem internet: vai pela fila. Devolve a Decisao (sempre libera)."""
        lid = uuid.uuid4().hex
        corpo = {"leituraId": lid, "sentido": sentido, "eventId": self.cfg.get("evento"), "motivo": motivo,
                 "portao": portao, "deviceId": device_id, "lidaEm": agora_iso(), "offline": not self.online}
        if uid:
            corpo["uid"] = uid
        self.fila.por("/api/catraca/manual", corpo)
        log.info("liberação do gerente (%s) em %s: %s", sentido, portao, motivo)
        self.ao_mudar()
        return Decisao(True, sentido, "LIBERADO", "PELO GERENTE", motivo, lid, uid or "", offline=not self.online)

    # ---------------------------------------------------------------- fundo
    def iniciar_sincronizacao(self):
        threading.Thread(target=self._sincronizar_sempre, name="sincronia", daemon=True).start()

    def parar(self):
        self._parar.set()

    def _sincronizar_sempre(self):
        proxima_lista = proximo_evento = proximo_diario = 0.0
        while not self._parar.is_set():
            agora = time.time()
            try:
                if self.conectado:
                    self.enviar_pendentes()
                    if agora >= proxima_lista:
                        self.baixar_lista()
                        proxima_lista = agora + 30
                    if agora >= proximo_evento:
                        self.conferir_evento_do_dia()
                        proximo_evento = agora + 300
                    if agora >= proximo_diario:
                        self.enviar_diario()
                        proximo_diario = agora + 3
            except Exception:
                log.exception("erro na sincronização")
            self._parar.wait(1)

    # ---------------------------------------------------------------- evento do dia
    def conferir_evento_do_dia(self):
        """Virou o dia ou começou outro evento: troca sozinho (o gerente não precisa clicar)."""
        if self.cfg.get("evento_fixo"):
            return
        try:
            st, evs = self.srv.chamar("GET", "/api/catraca/eventos", timeout=10)
        except SemRede:
            return self._marcar(False)
        if st != 200 or not isinstance(evs, list):
            return
        self.eventos = evs
        ev = evento_do_dia(evs, self.cfg.get("evento"))
        if ev and ev["id"] != self.cfg.get("evento"):
            self.escolher_evento(ev["id"])
            self.baixar_lista()
            self.ao_trocar_evento(ev)

    # ---------------------------------------------------------------- diário remoto
    def estado_para_o_painel(self):
        return {
            "conectado": self.conectado, "online": self.online,
            "evento": {"id": self.cfg.get("evento"), "nome": self.evento_nome},
            "pendentes": len(self.fila), "lista": len((self.lista or {}).get("pulseiras") or {}),
            "diarioGuardado": len(self.diario) if self.diario else 0,
            "servidor": self.srv.base, "ip": ip_deste_computador(),
            "catracas": self.estado_catracas(),
        }

    def enviar_diario(self):
        """Manda o estado e as linhas novas; recebe os pedidos feitos no painel."""
        if self.diario is None:  # diário vazio ainda precisa ir: é assim que chegam os pedidos do painel
            return
        lote = self.diario.proximo_lote()
        corpo = {"deviceId": str(self.cfg.get("computador") or "portaria")[:80], "versao": VERSAO,
                 "estado": self.estado_para_o_painel(), "linhas": lote}
        try:
            st, r = self.srv.chamar("POST", "/api/catraca/log", corpo, timeout=8)
        except SemRede:
            return self._marcar(False)
        if st == 200 and isinstance(r, dict):
            self.diario.confirmar(lote)
            for comando in r.get("comandos") or []:
                self._comando(comando)
        elif st in (400, 413) and lote:  # lote que o sistema nunca vai aceitar: não trava o resto
            logging.getLogger("ponte.diario").warning("sistema recusou %s linha(s) do diário (%s)", len(lote), st)
            self.diario.confirmar(lote)

    def _comando(self, comando):
        log.info("pedido do painel: %s", comando, extra={"tipo": "comando_remoto"})
        if comando == "baixar_lista":
            self.baixar_lista()
            log.info("lista sem internet baixada de novo: %s pulseira(s)",
                     len((self.lista or {}).get("pulseiras") or {}), extra={"tipo": "comando_remoto"})
        elif comando == "enviar_log_completo":
            texto = ""
            try:
                texto = (self.pasta / "ponte.log").read_text(encoding="utf-8", errors="replace")[-20000:]
            except OSError as e:
                texto = f"não leu o ponte.log: {e}"
            log.info("log completo do computador (últimas linhas)", extra={"tipo": "log_completo", "dados": {"log": texto}})
        else:
            try:
                self.ao_comando(comando)
            except Exception:
                log.exception("pedido do painel %s falhou", comando)

    def enviar_pendentes(self):
        while True:
            item = self.fila.primeiro()
            if not item:
                return
            try:
                st, r = self.srv.chamar("POST", item["caminho"], item["corpo"])
            except SemRede:
                self._marcar(False)
                return
            if st == 200 or (400 <= st < 500 and st not in (401, 408, 429)):
                if st != 200:  # recusado de vez (ex.: giro de leitura negada): fica só no log
                    log.warning("pendente recusado %s %s: %s", st, item["caminho"], r)
                self.fila.tirar_primeiro()
                self._marcar(True)
                continue
            self.fila.marcar_tentativa()
            log.warning("pendente não subiu (%s) %s", st, item["caminho"])
            return

    def baixar_lista(self):
        ev = self.cfg.get("evento")
        if not self.conectado or not ev:
            return
        try:
            st, r = self.srv.chamar("GET", f"/api/catraca/lista?eventId={urllib.parse.quote(ev)}", timeout=15)
        except SemRede:
            self._marcar(False)
            return
        if st == 200 and isinstance(r, dict):
            with self._trava_lista:
                usados = self.lista.get("usados", []) if self.lista.get("eventId") == ev else []
                self.lista = {"eventId": ev, "geradaEm": r.get("geradaEm"),
                              "pulseiras": {p["uid"]: p.get("nome", "") for p in r.get("pulseiras", [])},
                              "usados": usados}
                self._gravar_lista()
            self._marcar(True)

    def _gravar_lista(self):
        try:
            gravar_json(self._lista_arq, self.lista)
        except OSError:
            log.exception("não gravou a lista offline")

    def _marcar(self, online):
        mudou = online != self.online
        self.online = online
        if mudou:
            log.info("internet %s", "voltou" if online else "caiu")
        self.ao_mudar()
