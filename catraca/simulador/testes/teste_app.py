"""Roda o aplicativo de verdade (janela escondida) e encena um dia de portão + balcão."""
import importlib.machinery
import importlib.util
import sys
import time
from pathlib import Path

PASTA = Path(__file__).resolve().parent.parent
for f in ("pendentes.json", "lista-offline.json"):
    (PASTA / f).unlink(missing_ok=True)
loader = importlib.machinery.SourceFileLoader("catraca", str(PASTA / "catraca.pyw"))
spec = importlib.util.spec_from_loader("catraca", loader)
cat = importlib.util.module_from_spec(spec)
loader.exec_module(cat)
cat.winsound = None

raiz = cat.tk.Tk()
raiz.withdraw()
app = cat.App(raiz)
app.cfg["segundos_para_girar"] = 1
falhas = []


def esperar(cond, seg=15):
    fim = time.time() + seg
    while time.time() < fim:
        raiz.update()
        if cond():
            return True
        time.sleep(0.02)
    return False


def visor():
    return f"{app.l1.cget('text')} / {app.l2.cget('text')}"


def ultimo_hist():
    f = app.hist.get_children()
    return app.hist.item(f[0])["values"] if f else []


def confere(nome, ok, extra=""):
    print(("OK   " if ok else "FALHOU ") + nome + (f"  [{extra}]" if extra else ""))
    if not ok:
        falhas.append(nome)


def passar(uid, sentido, espera_l1, desiste=False):
    app.var_desiste.set(desiste)
    app.sentido.set(sentido)
    app.ultima_leitura = ("", "", 0.0)
    n = len(app.hist.get_children())
    app.ler(uid)
    esperar(lambda: not app.ocupado and len(app.hist.get_children()) > n)
    v = visor()
    confere(f"{sentido} {uid} -> {espera_l1}", v.startswith(espera_l1), f"{v} | {ultimo_hist()}")
    app.var_desiste.set(False)


def balcao(uid):
    app.balcao_ler(uid)
    esperar(lambda: app.lbl_aviso.cget("text") not in ("Lendo...",))
    return app.lbl_aviso.cget("text")


def baixa(forma="pix", recebido=""):
    app.forma.set(forma)
    app._forma_mudou()
    app.ent_recebido.delete(0, "end")
    app.ent_recebido.insert(0, recebido)
    app.dar_baixa()
    esperar(lambda: not app.lbl_aviso.cget("text").startswith("Confira") and app.bt_baixa.cget("text") != "Dando baixa...")
    return app.lbl_aviso.cget("text")


confere("conectou sozinho", esperar(lambda: app.conectado, 20), app.lbl_rodape.cget("text"))
confere("baixou a lista", esperar(lambda: len(app.lista.get("pulseiras") or {}) > 0, 20),
        str(len(app.lista.get("pulseiras") or {})))

# ---- portão online
passar("0000001001", "entrada", "BEM-VINDO")
passar("0000001001", "entrada", "JA ENTROU")
passar("0000001001", "saida", "PASSE NO BALCAO")
passar("9999999999", "entrada", "PULSEIRA")  # não cadastrada (qualquer negação com PULSEIRA...)
passar("0000001002", "entrada", "TEMPO ESGOTADO", desiste=True)
confere("desistência mostra TEMPO ESGOTADO", "Não girou" in str(ultimo_hist()) or "não girou" in str(ultimo_hist()), str(ultimo_hist()))
esperar(lambda: len(app.fila_envio) == 0, 10)
passar("0000001002", "entrada", "BEM-VINDO")  # entra de novo depois de desistir

# ---- balcão
t = balcao("0000001001")
confere("balcão: Maria sem consumo", app.bt_baixa.cget("text") == "Dar baixa (sem consumo)", t)
t = baixa()
confere("baixa sem consumo dada", t.startswith("BAIXA DADA"), t)
passar("0000001001", "saida", "")
confere("Maria sai depois da baixa", app.l1.cget("text") not in ("PASSE NO BALCAO", "ERRO NO SISTEMA"), visor())
passar("0000001001", "saida", "")
confere("Maria não sai duas vezes", app.l1.cget("text") != "BOA VIAGEM" and "negar" not in visor(), visor())

t = balcao("0000001002")
confere("balcão: Ana deve 45", "45,00" in app.bt_baixa.cget("text"), app.bt_baixa.cget("text"))
t = baixa("dinheiro", "40")
confere("dinheiro a menos recusado", "pelo menos" in t, t)
t = baixa("dinheiro", "50")
confere("baixa em dinheiro com troco", t.startswith("BAIXA DADA") and "5,00" in t, t)
passar("0000001002", "saida", "")
confere("Ana sai depois de pagar", app.l1.cget("text") not in ("PASSE NO BALCAO",), visor())

# ---- consumo lançado depois de ler no balcão (conta mudou)
passar("2012034017", "entrada", "BEM-VINDO")
balcao("2012034017")
app.cmb_item.current(0)
app.lancar()
esperar(lambda: "R$" in app.lbl_falta.cget("text"), 10)
confere("lançou no bar e o balcão mostra o valor", "R$" in app.lbl_falta.cget("text"), app.lbl_falta.cget("text"))
passar("2012034017", "saida", "PASSE NO BALCAO")
t = baixa("credito")
confere("baixa no crédito", t.startswith("BAIXA DADA"), t)
passar("2012034017", "saida", "")
confere("cartão 1 sai depois da baixa", app.l1.cget("text") != "PASSE NO BALCAO", visor())

# ---- sem internet
app.var_queda.set(True)
app._queda()
passar("0110264695", "entrada", "BEM-VINDO")
confere("offline: liberou pela lista", app.l2.cget("text") == "SEM INTERNET", visor())
passar("0110264695", "entrada", "JA ENTROU")
passar("0000001005", "entrada", "SEM SISTEMA")
passar("0110264695", "saida", "SEM SISTEMA")
confere("offline: guardou leituras", len(app.fila_envio) >= 2, str(len(app.fila_envio)))
app.var_queda.set(False)
app._queda()
confere("voltou a internet e subiu tudo", esperar(lambda: len(app.fila_envio) == 0, 20), str(len(app.fila_envio)))
passar("0110264695", "entrada", "JA ENTROU")  # o sistema já sabe que entrou

# ---- gerente libera na mão (PIN errado, depois certo)
respostas = iter(["0000", "1234", "cliente passou mal, saiu sem pulseira"])
cat.simpledialog.askstring = lambda *a, **k: next(respostas)
app.sentido.set("saida")
app.liberar_gerente()
confere("PIN errado recusado", "PIN" in app.lbl_rodape.cget("text"), app.lbl_rodape.cget("text"))
n = len(app.hist.get_children())
app.liberar_gerente()
esperar(lambda: not app.ocupado and len(app.hist.get_children()) > n)
confere("gerente liberou", visor().startswith("LIBERADO"), visor())
confere("liberação do gerente subiu", esperar(lambda: len(app.fila_envio) == 0, 15), str(len(app.fila_envio)))

print()
print("TUDO OK" if not falhas else f"{len(falhas)} FALHA(S): {falhas}")
raiz.destroy()
sys.exit(1 if falhas else 0)
