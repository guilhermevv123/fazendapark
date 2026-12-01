"""
Teste do diário remoto (log que sobe para o painel), dos pedidos de longe e da escolha
automática do evento, contra o sistema local (3105, depois de `node dados-catraca.mjs`).
    python testes/teste_diario.py
"""
import json
import logging
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from http.cookiejar import CookieJar
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from diario import DiarioRemoto, evento_do_dia  # noqa: E402
from nucleo import Ponte  # noqa: E402
from topdata import EasyInnerFalsa, Motor  # noqa: E402

BASE = "http://localhost:3105"
EVENTO = "3cd875a0-e230-448a-892b-d4cc840b1948"
falhas = []


def confere(nome, cond, detalhe=""):
    print(("  ok   " if cond else "  FALHOU ") + nome + ("" if cond else f"  → {detalhe}"))
    if not cond:
        falhas.append(nome)


def esperar(fn, segundos=12):
    fim = time.time() + segundos
    while time.time() < fim:
        if fn():
            return True
        time.sleep(0.1)
    return False


# ------------------------------------------------------------ evento do dia (sem sistema)
agora = datetime.now(timezone.utc)
iso = lambda d: d.isoformat()
ontem = {"id": "a", "nome": "ontem", "inicio": iso(agora - timedelta(days=1, hours=3)), "fim": iso(agora - timedelta(days=1))}
rolando = {"id": "b", "nome": "agora", "inicio": iso(agora - timedelta(hours=1)), "fim": iso(agora + timedelta(hours=5))}
amanha = {"id": "c", "nome": "amanhã", "inicio": iso(agora + timedelta(days=1)), "fim": iso(agora + timedelta(days=1, hours=8))}
confere("evento do dia: pega o que está acontecendo", evento_do_dia([ontem, rolando, amanha], "a")["id"] == "b")
confere("evento do dia: sem nada hoje, fica no escolhido", evento_do_dia([ontem, amanha], "a")["id"] == "a")
confere("evento do dia: sem escolhido, pega o próximo", evento_do_dia([ontem, amanha], None)["id"] == "c")
confere("evento do dia: lista vazia não quebra", evento_do_dia([], "x") is None)

# ------------------------------------------------------------ diário guarda sem internet
pasta = Path(tempfile.mkdtemp(prefix="diario-teste-"))
d = DiarioRemoto(pasta)
lg = logging.getLogger("ponte.teste_diario")
lg.setLevel(logging.INFO)
lg.addHandler(d)
lg.info("linha 1", extra={"tipo": "teste", "dados": {"x": 1}})
lg.error("linha de erro")
confere("diário guarda as linhas", len(d) == 2, len(d))
confere("erro grava no disco na hora", (pasta / "diario-pendente.json").exists())
d2 = DiarioRemoto(pasta)
confere("diário sobrevive a desligar o computador", len(d2) == 2, len(d2))
lg.removeHandler(d)

# ------------------------------------------------------------ ponte manda o diário para o sistema
cfg = {"evento": EVENTO, "segundos_giro": 1, "ping_segundos": 1, "digitos_uid": 10,
       "computador": f"teste-{int(time.time())}",
       "catracas": [{"nome": "Entrada", "inner": 1, "sentido": "entrada"},
                    {"nome": "Saída", "inner": 2, "sentido": "saida"}]}
ponte = Ponte(pasta, cfg)
diario = DiarioRemoto(pasta)
logging.getLogger("ponte").addHandler(diario)
logging.getLogger("ponte").setLevel(logging.INFO)
ponte.diario = diario
evs = ponte.conectar(BASE, "catraca@fazendapark.com.br", "catraca123")
confere("portaria entra no sistema", isinstance(evs, list), evs)
ponte.escolher_evento(EVENTO)
dll = EasyInnerFalsa(segundos_giro=0.3)
dll.ligar(1)
dll.ligar(2)
motor = Motor(dll, ponte, cfg)
ponte.estado_catracas = motor.estado_das_catracas
pedidos = []
ponte.ao_comando = lambda c: (pedidos.append(c), motor.reconectar_todas("pedido do painel"))
motor.start()
esperar(lambda: all(c.estado == "ESPERANDO" for c in motor.catracas))
dll.aproximar(1, "0000001001")
esperar(lambda: motor.catracas[0].hoje.get("liberou", 0) >= 1)
time.sleep(1.5)
ponte.enviar_diario()
confere("diário subiu e esvaziou a fila", len(diario) <= 2, len(diario))

# dono vê no painel
jar = CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def chamar(metodo, caminho, corpo=None):
    req = urllib.request.Request(BASE + caminho, method=metodo,
                                 data=json.dumps(corpo).encode() if corpo is not None else None,
                                 headers={"Content-Type": "application/json", "Origin": BASE})
    try:
        with op.open(req, timeout=15) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


st, _ = chamar("POST", "/api/auth/entrar", {"email": "dono@fazendapark.com.br", "senha": "diamond123"})
confere("dono entra", st == 200, st)
st, painel = chamar("GET", f"/api/admin/catraca/painel?device={cfg['computador']}")
confere("painel responde", st == 200, (st, painel))
ap = next((a for a in (painel or {}).get("aparelhos", []) if a["deviceId"] == cfg["computador"]), None)
confere("painel mostra o computador da portaria", ap is not None)
confere("painel mostra as 2 catracas conectadas",
        ap and len(ap["estado"]["catracas"]) == 2 and all(c["conectada"] for c in ap["estado"]["catracas"]),
        ap and ap["estado"].get("catracas"))
tipos = {l["tipo"] for l in painel.get("linhas", [])}
confere("diário tem o login e a decisão da pulseira", {"login", "decisao"} <= tipos, tipos)
dec = next((l for l in painel["linhas"] if l["tipo"] == "decisao"), {})
confere("decisão traz a pulseira e o motivo", (dec.get("dados") or {}).get("uid") == "0000001001", dec)

st, _ = chamar("POST", "/api/admin/catraca/comando", {"deviceId": cfg["computador"], "comando": "reconectar"})
confere("dono pede 'reconectar' de longe", st == 200, st)
ponte.enviar_diario()
confere("ponte recebe o pedido", pedidos == ["reconectar"], pedidos)
confere("catracas reconectam sozinhas", esperar(lambda: all(c.estado == "ESPERANDO" for c in motor.catracas), 15),
        [c.estado for c in motor.catracas])
ponte.enviar_diario()
confere("pedido não é entregue duas vezes", pedidos == ["reconectar"], pedidos)
st, _ = chamar("POST", "/api/admin/catraca/comando", {"deviceId": cfg["computador"], "comando": "enviar_log_completo"})
ponte.enviar_diario()
time.sleep(0.5)
ponte.enviar_diario()
st, painel = chamar("GET", f"/api/admin/catraca/painel?device={cfg['computador']}&busca=log%20completo")
confere("log completo chega no painel", st == 200 and any(l["tipo"] == "log_completo" for l in painel["linhas"]), painel)

# portaria NÃO vê o painel do dono
st, _ = ponte.srv.chamar("GET", "/api/admin/catraca/painel")
confere("usuário da portaria é barrado no painel", st in (401, 403), st)
# lixo não entra
st, _ = ponte.srv.chamar("POST", "/api/catraca/log", {"deviceId": "x", "linhas": [{"id": "curto"}]})
confere("diário inválido é recusado (400)", st == 400, st)

motor.parar()
ponte.parar()
print("\nTODOS OS CASOS OK" if not falhas else f"\n{len(falhas)} FALHA(S): {falhas}")
sys.exit(1 if falhas else 0)
