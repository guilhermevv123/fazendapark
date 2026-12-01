# Passa o Cartão 2 (já entrou), aperta Zerar histórico e confere que ele volta a entrar.
import importlib.machinery, time, tkinter as tk
from pathlib import Path
m = importlib.machinery.SourceFileLoader("catraca", str(Path(__file__).parents[1] / "catraca.pyw")).load_module()
raiz = tk.Tk(); raiz.withdraw(); app = m.App(raiz)
def esperar(seg, ate=None):
    fim = time.time() + seg
    while time.time() < fim:
        raiz.update(); time.sleep(0.02)
        if ate and ate(): break
esperar(3); print("conectado:", app.conectado)
app.cfg["evento"] = [e for e in app.eventos if e.get("slug") == "conquista-park-4-edicao"][0]["id"]
UID = "0110264695"
app.sentido.set("entrada"); app.ler(UID); esperar(2); print("antes:", app.l1.cget("text"), "/", app.l2.cget("text"), "| linhas:", len(app.hist.get_children()))
app.zerar(); esperar(90, lambda: not app.ocupado); esperar(0.5)
print("zerar:", app.l1.cget("text"), "/", app.l2.cget("text"), "|", app.lbl_conta.cget("text"), "| linhas:", len(app.hist.get_children()))
app.ler(UID); esperar(2); print("depois:", app.l1.cget("text"), "/", app.l2.cget("text"))
raiz.destroy()
