"""
Teste da ponte oficial inteira (núcleo + motor Topdata) com a catraca FALSA, contra o sistema local.
Antes: banco local + servidor na 3105 + `node dados-catraca.mjs` (zera os dados de teste).
    python testes/teste_ponte.py
"""
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from nucleo import Ponte  # noqa: E402
from topdata import EasyInnerFalsa, Motor, COMPL_ENTRADA, COMPL_SAIDA  # noqa: E402
import topdata  # noqa: E402

topdata.DEBOUNCE_SEGUNDOS = 0.3  # no teste a releitura é proposital; o eco tem caso próprio no fim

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
        time.sleep(0.05)
    return False


pasta = Path(tempfile.mkdtemp(prefix="ponte-teste-"))
cfg = {"evento": EVENTO, "segundos_giro": 1, "ping_segundos": 1, "digitos_uid": 10, "computador": "teste",
       "catracas": [{"nome": "Entrada", "inner": 1, "sentido": "entrada"},
                    {"nome": "Saída", "inner": 2, "sentido": "saida"}]}
ponte = Ponte(pasta, cfg)
evs = ponte.conectar(BASE, "catraca@fazendapark.com.br", "catraca123")
confere("login da portaria devolve o evento", isinstance(evs, list) and any(e["id"] == EVENTO for e in evs), evs)
ponte.escolher_evento(EVENTO)
ponte.baixar_lista()
confere("lista sem internet baixada", "0000001001" in ponte.lista.get("pulseiras", {}), ponte.lista)

dll = EasyInnerFalsa(segundos_giro=0.4)
dll.ligar(1)
dll.ligar(2)
avisos = []
motor = Motor(dll, ponte, cfg, ao_evento=lambda c, t, tipo: avisos.append((c.inner if c else 0, t, tipo)))
motor.start()
e, s = motor.catracas
confere("as duas catracas conectam e configuram", esperar(lambda: e.estado == s.estado == "ESPERANDO"), [e.estado, s.estado])
confere("configurou online com lista branca e troca automática",
        any(ch[0] == "HabilitarMudancaOnLineOffLine" and ch[1] == 2 for ch in dll.chamadas)
        and any(ch[0] == "DefinirTipoListaAcesso" and ch[1] == 1 for ch in dll.chamadas))
confere("visor parado mostra ENTRADA / SAIDA", "ENTRADA" in dll.padrao.get(1, "") and "SAIDA" in dll.padrao.get(2, ""),
        dll.padrao)


def passar(inner, cartao, compl=COMPL_ENTRADA):
    time.sleep(0.4)  # passa da janela do eco
    n_lib, n_av = len(dll.liberacoes), len(avisos)
    dll.aproximar(inner, cartao, compl)
    esperar(lambda: len(avisos) > n_av and motor.catracas[inner - 1].estado in ("ESPERANDO", "AVISO", "PRONTA")
            and motor.catracas[inner - 1].decisao is None)
    time.sleep(0.1)
    return len(dll.liberacoes) > n_lib, dll.mensagens.get(inner, "")


def esperar_ociosa(inner):
    esperar(lambda: motor.catracas[inner - 1].estado == "ESPERANDO", 8)


print("\nentrada")
lib, msg = passar(1, "00002012034017")  # o leitor manda 14 dígitos; a ponte fica com os 10 últimos
confere("Cartão 1 (14 dígitos) entra", lib and "BEM-VINDO" in msg, msg)
esperar_ociosa(1)
lib, msg = passar(1, "2012034017")
confere("Cartão 1 de novo é barrado (já entrou)", not lib and "JA" in msg, msg)
esperar_ociosa(1)
dll.desistir[1] = True
lib, msg = passar(1, "0000001001")
confere("Maria liberada mas desiste (não gira)", lib, msg)
esperar(lambda: any("não girou" in a[1] for a in avisos[-3:]))
esperar_ociosa(1)
ponte.enviar_pendentes()  # o giro=false sobe pela fila
lib, msg = passar(1, "0000001001")
confere("Maria pode tentar de novo e entra", lib and "BEM-VINDO" in msg, msg)
esperar_ociosa(1)
lib, msg = passar(1, "9999999999")
confere("pulseira desconhecida barrada", not lib, msg)
esperar_ociosa(1)

print("\nsaída")
lib, msg = passar(2, "2012034017", COMPL_SAIDA)
confere("Cartão 1 sem baixa NÃO sai (PASSE NO BALCAO)", not lib and "BALCAO" in msg, msg)
esperar_ociosa(2)

print("\nsem internet")
ponte.srv.simular_queda = True
lib, msg = passar(1, "0110264695")
confere("Cartão 2 entra pela lista guardada", lib and "SEM INTERNET" in msg, msg)
esperar_ociosa(1)
lib, msg = passar(1, "0110264695")
confere("Cartão 2 de novo: barrado pela lista", not lib and "JA ENTROU" in msg, msg)
esperar_ociosa(1)
lib, msg = passar(2, "0000001001", COMPL_SAIDA)
confere("saída sem internet: não abre", not lib and "GERENTE" in msg, msg)
esperar_ociosa(2)
s.pedir_manual("saida", "teste: gerente liberou sem internet")
confere("gerente libera a saída na mão", esperar(lambda: any("PELO GERENTE" in x for x in [dll.mensagens.get(2, "")])), dll.mensagens)
esperar_ociosa(2)
pend = len(ponte.fila)
confere("leituras sem internet guardadas em disco", pend >= 3 and (pasta / "pendentes.json").exists(), pend)
ponte.srv.simular_queda = False
ponte.enviar_pendentes()
confere("internet voltou: tudo subiu", len(ponte.fila) == 0, ponte.fila.itens)

print("\ncabo da catraca solto")
dll.ligar(2, False)
confere("ponte percebe a catraca caída", esperar(lambda: not s.conectada, 6), s.estado)
dll.ligar(2, True)
confere("e reconecta sozinha", esperar(lambda: s.conectada and s.estado == "ESPERANDO", 20), s.estado)

print("\neco do leitor")
topdata.DEBOUNCE_SEGUNDOS = 3
esperar_ociosa(1)
n_dec = len([a for a in avisos])
dll.aproximar(1, "0000001003")
esperar(lambda: len(avisos) > n_dec and motor.catracas[0].decisao is None)
esperar_ociosa(1)
n_dec = len(avisos)
dll.aproximar(1, "0000001003")  # mesma pulseira logo depois: eco, não vira nova pergunta ao sistema
time.sleep(1.0)
confere("mesma pulseira lida de novo em menos de 3 s é ignorada", len(avisos) == n_dec, avisos[n_dec:])

motor.parar()
ponte.parar()
shutil.rmtree(pasta, ignore_errors=True)
print("\n" + ("TODOS OS CASOS OK" if not falhas else f"{len(falhas)} FALHA(S): {falhas}"))
sys.exit(1 if falhas else 0)
