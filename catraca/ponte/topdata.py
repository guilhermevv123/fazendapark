"""
Driver da Topdata (linha Catraca 4 / Fit 4) pelo kit oficial EasyInner.dll — modo ONLINE.

Como a Topdata funciona (Manual de Integração SDK Inner Acesso):
  - o computador abre a porta TCP (3570) e as catracas, configuradas com o IP deste computador,
    se conectam a ele; cada uma tem um número (Inner 1, 2...);
  - a EasyInner.dll é de 32 bits: o programa precisa rodar num Python/EXE de 32 bits (x86);
  - UMA linha (thread) fala com todas as catracas, em máquina de estados:
      CONECTAR → CONFIGURAR → PRONTA (formas de entrada + mensagem padrão) → ESPERANDO
      → (pulseira) DECIDINDO → liberar ou negar → CONFERINDO GIRO (origem 6 girou / 5 não girou)
      → PRONTA … ; qualquer erro de comunicação → RECONECTAR (espera crescente, até 15 s).
  - parada, a catraca recebe PingOnLine de tempo em tempo; se o computador sumir por mais de
    `offline_apos_segundos`, ela passa sozinha para o modo offline. Lá ela decide pela lista
    própria — que fica VAZIA (lista branca): sem o computador, ninguém passa sem o gerente.

A decisão (que demora até ~8 s se a internet engasgar) roda fora da linha da catraca, para uma
catraca não travar a outra. `EasyInnerFalsa` imita a DLL para testar tudo sem o aparelho.

PONTOS A CONFIRMAR NA BANCADA (catraca de verdade): o tipo de leitor (`tipo_leitor`) e quantos
dígitos chegam no cartão (`digitos_cartao`, `digitos_uid`); o código de "sem eventos" do
ReceberDadosOnLine; e se a liberação usa o lado normal ou invertido (`invertida`).
"""
import ctypes
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

log = logging.getLogger("ponte.topdata")

OK = 0
# origens do ReceberDadosOnLine (manual 4.3.2)
TECLADO, LEITOR1, LEITOR2, FIM_TEMPO, GIROU, QRCODE = 1, 2, 3, 5, 6, 21
NOMES_DA_ORIGEM = {TECLADO: "teclado", LEITOR1: "leitor 1", LEITOR2: "leitor 2", 4: "sensor",
                   FIM_TEMPO: "fim do tempo (não girou)", GIROU: "giro", 7: "urna", QRCODE: "QR code"}
LEITORES = (TECLADO, LEITOR1, LEITOR2, QRCODE)
DEBOUNCE_SEGUNDOS = 3  # a mesma pulseira lida de novo logo depois da decisão é eco do leitor
# complemento numa leitura de cartão: 1 = entrada, 0 = saída
COMPL_ENTRADA, COMPL_SAIDA = 1, 0


class ErroDll(Exception):
    pass


# ==================================================================== a DLL de verdade
class EasyInner:
    """Casca fina sobre a EasyInner.dll (stdcall, strings ANSI, 32 bits)."""

    def __init__(self, caminho="EasyInner.dll"):
        if ctypes.sizeof(ctypes.c_void_p) != 4:
            raise ErroDll("A EasyInner.dll é de 32 bits: rode a ponte com o Python/EXE de 32 bits (x86).")
        p = Path(caminho)
        try:
            self.d = ctypes.WinDLL(str(p.resolve()) if p.exists() else caminho)
        except OSError as e:
            raise ErroDll(f"Não carregou a EasyInner.dll ({e}). Ela vem no kit da Topdata: "
                          "copie para a pasta da ponte. Também precisa do .NET Framework 3.5.") from e
        b, i, s, u = ctypes.c_ubyte, ctypes.c_int, ctypes.c_char_p, ctypes.POINTER(ctypes.c_ubyte)
        assinaturas = {
            "DefinirTipoConexao": [b], "AbrirPortaComunicacao": [i], "PingOnLine": [i],
            "DefinirPadraoCartao": [b], "DefinirQuantidadeDigitosCartao": [b], "ConfigurarTipoLeitor": [b],
            "ConfigurarInnerOnLine": [], "ConfigurarInnerOffLine": [], "HabilitarTeclado": [b, b],
            "ConfigurarLeitor1": [b], "ConfigurarLeitor2": [b], "ConfigurarAcionamento1": [b, b],
            "ConfigurarAcionamento2": [b, b], "DefinirTipoListaAcesso": [b], "EnviarConfiguracoes": [i],
            "HabilitarMudancaOnLineOffLine": [b, b], "DefinirMensagemPadraoMudancaOffLine": [b, s],
            "DefinirMensagemPadraoMudancaOnLine": [b, s], "EnviarConfiguracoesMudancaAutomaticaOnLineOffLine": [i],
            "EnviarFormasEntradasOnLine": [i, b, b, b, b, b], "EnviarMensagemPadraoOnLine": [i, b, s],
            "EnviarMensagemTemporariaOnLine": [i, b, s, b], "LiberarCatracaEntrada": [i],
            "LiberarCatracaSaida": [i], "LiberarCatracaEntradaInvertida": [i], "LiberarCatracaSaidaInvertida": [i],
            "AcionarBipCurto": [i],
            "ReceberDadosOnLine": [i, u, u, ctypes.c_char_p, u, u, u, u, u, u],
        }
        for nome, args in assinaturas.items():
            fn = getattr(self.d, nome)
            fn.argtypes, fn.restype = args, ctypes.c_ubyte
        self.d.FecharPortaComunicacao.argtypes, self.d.FecharPortaComunicacao.restype = [], None

    def __getattr__(self, nome):  # textos vão em ANSI
        fn = getattr(self.d, nome)

        def chamar(*a):
            return fn(*[x.encode("latin-1", "replace") if isinstance(x, str) else x for x in a])
        return chamar

    def ReceberDadosOnLine(self, inner):
        """→ (ret, origem, complemento, cartao)"""
        v = [ctypes.c_ubyte(0) for _ in range(8)]
        buf = ctypes.create_string_buffer(128)
        ret = self.d.ReceberDadosOnLine(inner, ctypes.byref(v[0]), ctypes.byref(v[1]), buf,
                                        *[ctypes.byref(x) for x in v[2:]])
        return ret, v[0].value, v[1].value, buf.value.decode("latin-1", "replace").strip()


# ==================================================================== a DLL de mentira (testes)
class EasyInnerFalsa:
    """Imita a EasyInner.dll: catracas na memória. Pra testar o motor inteiro sem o aparelho."""

    def __init__(self, segundos_giro=0.6):
        self._t = threading.Lock()
        self.conectadas = {}      # inner -> bool (cabo ligado?)
        self.eventos = {}         # inner -> [(quando, origem, complemento, cartao)]
        self.desistir = {}        # inner -> bool: a próxima liberação não gira
        self.mensagens = {}       # inner -> última mensagem temporária
        self.padrao = {}          # inner -> mensagem padrão
        self.liberacoes = []      # (inner, 'entrada'|'saida')
        self.chamadas = []
        self.segundos_giro = segundos_giro

    # controle do teste / da tela
    def ligar(self, inner, ligada=True):
        with self._t:
            self.conectadas[inner] = ligada

    def aproximar(self, inner, cartao, complemento=COMPL_ENTRADA, origem=LEITOR1):
        with self._t:
            self.eventos.setdefault(inner, []).append((time.time(), origem, complemento, cartao))

    def _ok(self, inner):
        return OK if self.conectadas.get(inner) else 1

    def _reg(self, nome, *a):
        self.chamadas.append((nome,) + a)
        return OK

    # o que a ponte chama
    def DefinirTipoConexao(self, t): return self._reg("DefinirTipoConexao", t)
    def AbrirPortaComunicacao(self, p): return self._reg("AbrirPortaComunicacao", p)
    def FecharPortaComunicacao(self): self._reg("FecharPortaComunicacao")
    def PingOnLine(self, i): return self._ok(i)
    def EnviarConfiguracoes(self, i): return self._ok(i)
    def EnviarConfiguracoesMudancaAutomaticaOnLineOffLine(self, i): return self._ok(i)

    def EnviarFormasEntradasOnLine(self, i, *a): return self._ok(i)

    def EnviarMensagemPadraoOnLine(self, i, data, msg):
        self.padrao[i] = msg
        return self._ok(i)

    def EnviarMensagemTemporariaOnLine(self, i, data, msg, tempo):
        self.mensagens[i] = msg
        return self._ok(i)

    def AcionarBipCurto(self, i): return self._ok(i)

    def _liberar(self, i, sentido):
        if self._ok(i) != OK:
            return 1
        with self._t:
            self.liberacoes.append((i, sentido))
            desiste = self.desistir.pop(i, False)
            ev = (FIM_TEMPO, 0, "") if desiste else (GIROU, COMPL_ENTRADA if sentido == "entrada" else COMPL_SAIDA, "")
            self.eventos.setdefault(i, []).append((time.time() + self.segundos_giro,) + ev)
        return OK

    def LiberarCatracaEntrada(self, i): return self._liberar(i, "entrada")
    def LiberarCatracaSaida(self, i): return self._liberar(i, "saida")
    def LiberarCatracaEntradaInvertida(self, i): return self._liberar(i, "entrada")
    def LiberarCatracaSaidaInvertida(self, i): return self._liberar(i, "saida")

    def ReceberDadosOnLine(self, i):
        if self._ok(i) != OK:
            return 1, 0, 0, ""
        with self._t:
            fila = self.eventos.get(i) or []
            agora = time.time()
            for n, (quando, origem, compl, cartao) in enumerate(fila):
                if quando <= agora:
                    fila.pop(n)
                    return OK, origem, compl, cartao
        return 128, 0, 0, ""  # "sem eventos"

    def __getattr__(self, nome):  # Configurar*, Definir*, Habilitar*: só registra
        if nome[:1].isupper():
            return lambda *a: self._reg(nome, *a)
        raise AttributeError(nome)


# ==================================================================== uma catraca
class Catraca:
    def __init__(self, c):
        self.nome = c.get("nome") or f"Catraca {c['inner']}"
        self.inner = int(c["inner"])
        self.sentido = c.get("sentido", "entrada")       # 'entrada' | 'saida' | 'ambos'
        self.invertida = bool(c.get("invertida", False))
        self.portao = c.get("portao") or f"catraca-{self.inner}"
        self.estado = "CONECTAR"
        self.conectada = False
        self.erros = 0
        self.proxima = 0.0
        self.ultimo_ping = 0.0
        self.futuro = None
        self.decisao = None
        self.prazo = 0.0
        self.espera_ate = 0.0
        self.comandos = []
        self.ultima = ""                                  # o que aparece na tela da ponte
        self.trava = threading.Lock()
        self.hoje = {"dia": time.strftime("%Y-%m-%d"), "leu": 0, "liberou": 0, "negou": 0,
                     "girou": 0, "desistiu": 0, "quedas": 0, "erros": 0}
        self.ultimo_cartao = ("", 0.0)
        self.desde = time.time()

    def contar(self, chave):
        dia = time.strftime("%Y-%m-%d")
        if self.hoje["dia"] != dia:
            self.hoje = {k: 0 for k in self.hoje}
            self.hoje["dia"] = dia
        self.hoje[chave] = self.hoje.get(chave, 0) + 1

    def para_o_painel(self):
        return {"nome": self.nome, "inner": self.inner, "sentido": self.sentido, "portao": self.portao,
                "conectada": self.conectada, "estado": self.estado, "erros": self.erros,
                "ultima": self.ultima, "hoje": dict(self.hoje),
                "desdeSegundos": int(time.time() - self.desde)}

    def pedir_manual(self, sentido, motivo):
        with self.trava:
            self.comandos.append(("manual", sentido, motivo))


# ==================================================================== o motor
class Motor(threading.Thread):
    """Uma linha para todas as catracas (o manual pede assim)."""

    def __init__(self, dll, ponte, cfg, ao_evento=None):
        super().__init__(name="motor-topdata", daemon=True)
        self.dll, self.ponte, self.cfg = dll, ponte, cfg
        self.catracas = [Catraca(c) for c in cfg.get("catracas", [])]
        self.ao_evento = ao_evento or (lambda catraca, texto, tipo: None)
        self._parar = threading.Event()
        self._pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="decisao")
        self.porta_aberta = False

    def parar(self):
        self._parar.set()

    def estado_das_catracas(self):
        return [c.para_o_painel() for c in self.catracas]

    def reconectar_todas(self, motivo="pedido do painel"):
        """Força cada catraca a refazer conexão e configuração (no próximo passo do motor)."""
        for c in self.catracas:
            with c.trava:
                c.comandos.append(("reconectar", motivo))
            if c.estado == "RECONECTAR":
                c.proxima = 0.0

    def run(self):
        try:
            self._abrir_porta()
        except Exception as e:
            log.exception("não abriu a porta")
            self.ao_evento(None, f"Não abriu a porta {self.cfg.get('porta', 3570)}: {e}", "erro")
            return
        while not self._parar.is_set():
            for c in self.catracas:
                try:
                    self._passo(c)
                except Exception as e:  # nada derruba o motor
                    c.contar("erros")
                    log.exception("erro no passo da %s", c.nome, extra={"tipo": "erro", "catraca": c.nome})
                    self._falha(c, f"erro: {e}")
            self._parar.wait(0.05)
        try:
            self.dll.FecharPortaComunicacao()
        except Exception:
            pass
        self._pool.shutdown(wait=False)

    def _abrir_porta(self):
        if self.dll.DefinirTipoConexao(2) != OK:          # 2 = TCP/IP porta fixa
            raise ErroDll("DefinirTipoConexao falhou")
        ret = self.dll.AbrirPortaComunicacao(int(self.cfg.get("porta", 3570)))
        if ret != OK:
            raise ErroDll(f"AbrirPortaComunicacao devolveu {ret} (porta ocupada ou bloqueada no firewall?)")
        self.porta_aberta = True
        log.info("porta %s aberta", self.cfg.get("porta", 3570))

    # ---------------------------------------------------------------- estados
    def _passo(self, c):
        agora = time.time()
        e = c.estado
        if e == "RECONECTAR":
            if agora >= c.proxima:
                c.estado = "CONECTAR"
        elif e == "CONECTAR":
            if self.dll.PingOnLine(c.inner) == OK:
                c.estado = "CONFIGURAR"
            else:
                self._falha(c, "sem resposta")
        elif e == "CONFIGURAR":
            self._configurar(c)
            c.conectada, c.erros = True, 0
            self._avisar(c, "conectada e configurada", "ok")
            c.estado = "PRONTA"
        elif e == "PRONTA":
            self._pronta(c)
            c.estado = "ESPERANDO"
        elif e == "ESPERANDO":
            self._esperando(c, agora)
        elif e == "DECIDINDO":
            self._ping_se_preciso(c, agora)
            if c.futuro and c.futuro.done():
                self._aplicar(c, c.futuro.result())
        elif e == "AVISO":  # mensagem de "negado" no visor por uns segundos
            self._ping_se_preciso(c, agora)
            if agora >= c.espera_ate:
                self._rearmar_eco(c, agora)
                c.estado = "PRONTA"
        elif e == "CONFERINDO_GIRO":
            self._conferir_giro(c, agora)

    def _exigir(self, ret, oque, c):
        if ret != OK:
            raise ErroDll(f"{oque} devolveu {ret} na {c.nome}")

    def _configurar(self, c):
        d, cfg = self.dll, self.cfg
        leitor = {"entrada": 1, "saida": 2, "ambos": 3}.get(c.sentido, 3)
        giro = int(cfg.get("segundos_giro", 8))

        def base():
            d.DefinirPadraoCartao(int(cfg.get("padrao_cartao", 1)))           # 1 = livre
            d.DefinirQuantidadeDigitosCartao(int(cfg.get("digitos_cartao", 14)))
            d.ConfigurarTipoLeitor(int(cfg.get("tipo_leitor", 2)))            # 2 = proximidade Abatrack II
            d.ConfigurarLeitor1(leitor)
            d.ConfigurarLeitor2(0)
            d.HabilitarTeclado(0, 0)
            d.ConfigurarAcionamento1(1, giro)                                 # 1 = registra entrada/saída
            d.ConfigurarAcionamento2(0, 0)

        # 1) offline: lista branca vazia → sem o computador ninguém passa (só o gerente)
        d.ConfigurarInnerOffLine()
        base()
        d.DefinirTipoListaAcesso(1)
        self._exigir(d.EnviarConfiguracoes(c.inner), "EnviarConfiguracoes(offline)", c)
        # 2) troca automática: sem PingOnLine por N s, a catraca vai pro offline sozinha
        d.HabilitarMudancaOnLineOffLine(2, int(cfg.get("offline_apos_segundos", 10)))
        d.DefinirMensagemPadraoMudancaOffLine(0, "SEM SISTEMA     CHAME O GERENTE ")
        d.DefinirMensagemPadraoMudancaOnLine(0, self._padrao(c))
        self._exigir(d.EnviarConfiguracoesMudancaAutomaticaOnLineOffLine(c.inner), "MudancaAutomatica", c)
        # 3) online: quem decide é a ponte
        d.ConfigurarInnerOnLine()
        base()
        self._exigir(d.EnviarConfiguracoes(c.inner), "EnviarConfiguracoes(online)", c)

    def _padrao(self, c):
        l2 = {"entrada": "ENTRADA", "saida": "SAIDA"}.get(c.sentido, "APROXIME")
        return (self.cfg.get("mensagem_padrao") or "CONQUISTA PARK")[:16].ljust(16) + l2[:16].ljust(16)

    def _pronta(self, c):
        # 2 = só leitor 1 (manual: reenviar depois de CADA dado recebido)
        self._exigir(self.dll.EnviarFormasEntradasOnLine(c.inner, 0, 0, 2, 10, 17), "EnviarFormasEntradasOnLine", c)
        self._exigir(self.dll.EnviarMensagemPadraoOnLine(c.inner, 0, self._padrao(c)), "EnviarMensagemPadraoOnLine", c)

    def _esperando(self, c, agora):
        with c.trava:
            cmd = c.comandos.pop(0) if c.comandos else None
        if cmd and cmd[0] == "reconectar":
            self._registrar(c, "aviso", "reconectar", f"reconectando ({cmd[1]})")
            c.conectada, c.erros, c.proxima, c.estado = False, 0, 0.0, "RECONECTAR"
            return
        if cmd:
            _, sentido, motivo = cmd
            self._registrar(c, "aviso", "manual", f"liberação pelo gerente ({sentido}): {motivo}",
                            {"sentido": sentido, "motivo": motivo})
            dec = self.ponte.manual(sentido, motivo, c.portao, self._device(c))
            return self._aplicar(c, dec)
        ret, origem, compl, cartao = self.dll.ReceberDadosOnLine(c.inner)
        if ret == OK:
            nome_origem = NOMES_DA_ORIGEM.get(origem, f"origem {origem}")
            if origem in LEITORES and cartao:
                ultimo, quando = c.ultimo_cartao
                if cartao == ultimo and agora - quando < DEBOUNCE_SEGUNDOS:
                    self._registrar(c, "info", "eco", f"ignorou leitura repetida de {cartao} (eco do leitor)",
                                    {"cartao": cartao})
                    c.estado = "PRONTA"
                    return
                sentido = c.sentido if c.sentido in ("entrada", "saida") else (
                    "entrada" if compl == COMPL_ENTRADA else "saida")
                c.ultima = f"leu {cartao} ({sentido})"
                c.contar("leu")
                self._registrar(c, "info", "leitura", f"leu {cartao} pelo {nome_origem} ({sentido})",
                                {"cartao": cartao, "origem": origem, "complemento": compl, "sentido": sentido})
                c.futuro = self._pool.submit(self.ponte.decidir, cartao, sentido, c.portao, self._device(c))
                c.estado = "DECIDINDO"
            elif origem in LEITORES:
                self._registrar(c, "aviso", "leitura_vazia",
                                f"o {nome_origem} mandou leitura sem número (pulseira mal lida?)", {"origem": origem})
                c.estado = "PRONTA"
            elif origem == GIROU:
                # giro sem liberação do sistema: braço solto, liberada no teclado dela ou forçada
                self._registrar(c, "aviso", "giro_sem_liberacao",
                                "a catraca girou sem o sistema liberar (braço solto, teclado da catraca ou forçada)",
                                {"complemento": compl})
                c.estado = "PRONTA"
            else:
                self._registrar(c, "info", "evento", f"evento da catraca: {nome_origem}",
                                {"origem": origem, "complemento": compl, "cartao": cartao or None})
                c.estado = "PRONTA"  # sensor, urna, fim de tempo solto: só rearma
            return
        if ret != 128 and ret != getattr(c, "ultimo_ret_estranho", None):
            c.ultimo_ret_estranho = ret
            self._registrar(c, "aviso", "retorno", f"ReceberDadosOnLine devolveu {ret}", {"ret": ret})
        self._ping_se_preciso(c, agora)

    @staticmethod
    def _rearmar_eco(c, agora):
        """A janela do eco conta a partir de quando a catraca volta a ler, não da decisão:
        enquanto o visor mostra o aviso ou espera o giro, o leitor pode guardar a mesma pulseira."""
        if c.ultimo_cartao[0]:
            c.ultimo_cartao = (c.ultimo_cartao[0], agora)

    def _aplicar(self, c, dec):
        c.futuro = None
        quem = dec.nome or dec.uid or "-"
        if dec.uid:
            c.ultimo_cartao = (dec.uid, time.time())
        c.contar("liberou" if dec.liberar else "negou")
        msg = dec.l1.ljust(16)[:16] + dec.l2.ljust(16)[:16]
        if not dec.liberar:
            self.dll.EnviarMensagemTemporariaOnLine(c.inner, 0, msg, 3)
            self.dll.AcionarBipCurto(c.inner)
            c.ultima = f"NEGOU {quem}: {dec.l1} {dec.l2}"
            self._avisar(c, f"negou {quem} ({dec.sentido}): {dec.mensagem}", "off" if dec.offline else "nao")
            c.espera_ate = time.time() + 3
            c.estado = "AVISO"
            return
        self.dll.EnviarMensagemTemporariaOnLine(c.inner, 0, msg, int(self.cfg.get("segundos_giro", 8)))
        fn = {("entrada", False): "LiberarCatracaEntrada", ("saida", False): "LiberarCatracaSaida",
              ("entrada", True): "LiberarCatracaEntradaInvertida",
              ("saida", True): "LiberarCatracaSaidaInvertida"}[(dec.sentido, c.invertida)]
        ret = getattr(self.dll, fn)(c.inner)
        if ret != OK:  # o sistema já registrou a liberação: avisa que não girou, senão conta como passou
            self.ponte.girou(dec, False)
            raise ErroDll(f"{fn} devolveu {ret} na {c.nome}")
        c.decisao = dec
        c.prazo = time.time() + int(self.cfg.get("segundos_giro", 8)) + 5
        c.ultima = f"LIBEROU {quem}: {dec.l1} {dec.l2}"
        self._avisar(c, f"liberou {quem} ({dec.sentido}){' SEM INTERNET' if dec.offline else ''}", "sim")
        c.estado = "CONFERINDO_GIRO"

    def _conferir_giro(self, c, agora):
        ret, origem, _, _ = self.dll.ReceberDadosOnLine(c.inner)
        girou = None
        if ret == OK and origem == GIROU:
            girou = True
        elif ret == OK and origem == FIM_TEMPO:
            girou = False
        elif agora > c.prazo:
            girou = False
            self._registrar(c, "aviso", "giro", "sem confirmação de giro no prazo; contando como não girou")
        elif ret == OK and origem in LEITORES:
            # outra pulseira encostou antes do giro anterior: ignora (a pessoa tenta de novo)
            self._registrar(c, "info", "leitura_ignorada", "leitura ignorada: a catraca ainda espera o giro anterior")
            self._ping_se_preciso(c, agora)
            return
        else:
            self._ping_se_preciso(c, agora)
            return
        dec, c.decisao = c.decisao, None
        self.ponte.girou(dec, girou)
        c.contar("girou" if girou else "desistiu")
        quem = dec.nome or dec.uid or "-"
        c.ultima = f"{'GIROU' if girou else 'NÃO GIROU'} {quem}"
        self._avisar(c, f"{quem} {'passou' if girou else 'não girou (não conta)'}", "sim" if girou else "off")
        if girou:  # quem desistiu pode encostar de novo na hora; quem passou, o eco é ignorado
            self._rearmar_eco(c, time.time())
        c.estado = "PRONTA"

    # ---------------------------------------------------------------- apoio
    def _ping_se_preciso(self, c, agora):
        if agora - c.ultimo_ping >= float(self.cfg.get("ping_segundos", 3)):
            c.ultimo_ping = agora
            if self.dll.PingOnLine(c.inner) != OK:
                self._falha(c, "parou de responder")

    def _falha(self, c, motivo):
        if c.conectada:
            c.contar("quedas")
            self._avisar(c, f"desconectou ({motivo})", "erro")
        elif c.erros + 1 in (5, 30, 120):
            self._registrar(c, "aviso", "conexao", f"ainda sem conectar ({c.erros + 1} tentativas): {motivo}. "
                            "Confira o cabo, o IP deste computador no menu da catraca e a porta no firewall.")
        c.conectada = False
        c.erros += 1
        c.proxima = time.time() + min(2 * c.erros, 15)
        c.estado = "RECONECTAR"
        if c.decisao is not None:  # caiu no meio do giro: não dá pra saber; o sistema conta como passou
            log.warning("%s caiu esperando o giro da leitura %s", c.nome, c.decisao.leitura_id)
            c.decisao = None

    def _device(self, c):
        return f"{self.cfg.get('computador', 'ponte')}-inner{c.inner}"

    def _registrar(self, c, nivel, tipo, texto, dados=None):
        lv = {"info": logging.INFO, "aviso": logging.WARNING, "erro": logging.ERROR}[nivel]
        log.log(lv, "%s: %s", c.nome if c else "ponte", texto,
                extra={"tipo": tipo, "catraca": c.nome if c else None, "dados": dados})

    def _avisar(self, c, texto, tipo):
        log.log(logging.ERROR if tipo == "erro" else logging.INFO, "%s: %s", c.nome if c else "ponte", texto,
                extra={"tipo": "conexao" if tipo in ("ok", "erro") else "passagem",
                       "catraca": c.nome if c else None})
        try:
            self.ao_evento(c, texto, tipo)
        except Exception:
            log.exception("tela não recebeu o aviso")
