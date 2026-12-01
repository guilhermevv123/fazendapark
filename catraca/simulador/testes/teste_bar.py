# Teste do caminho do bar: entra, consome, saída barrada, paga, sai. Banco LOCAL de teste.
import json, sys, uuid, urllib.request, urllib.error
from http.cookiejar import CookieJar
B = "http://localhost:3105"
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
def chamar(m, c, corpo=None):
    r = urllib.request.Request(B + c, data=json.dumps(corpo).encode() if corpo is not None else None, method=m,
                               headers={"content-type": "application/json", "origin": B})
    try:
        with op.open(r) as x: return x.status, json.loads(x.read() or b"null")
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"null")
UID = sys.argv[1] if len(sys.argv) > 1 else "0110264695"
chamar("POST", "/api/auth/entrar", {"email": "dono@fazendapark.com.br", "senha": "diamond123"})
ev = [e for e in chamar("GET", "/api/admin/eventos")[1] if e.get("slug") == "conquista-park-4-edicao"][0]["id"]
card = chamar("GET", "/api/comandas/cardapio")[1]
cerv = [i for i in card["itens"] if i["nome"] == "Cerveja lata"][0]
passa = lambda s: chamar("POST", "/api/catraca/passagem", {"uid": UID, "sentido": s, "eventId": ev})[1]
print("1 entrada ", passa("entrada").get("display"))
st, r = chamar("POST", "/api/comandas/pedidos", {"pedidos": [{"idLocal": str(uuid.uuid4()), "uid": UID,
       "pontoId": card["pontos"][0]["id"], "cliente": "teste", "itens": [{"itemId": cerv["id"], "quantidade": 2}]}]})
print("2 pedido  ", r["resultados"][0].get("ok"), r["resultados"][0].get("mensagem", ""))
print("3 saída   ", passa("saida").get("display"))
conta = chamar("GET", f"/api/comandas/pulseira/{UID}")[1]["conta"]
st, r = chamar("GET", f"/api/comandas/conta/{conta['id']}")
falta = r.get("faltaCents", r.get("conta", {}).get("faltaCents"))
print("  conta", conta["numero"], "falta", falta)
st, r = chamar("POST", f"/api/comandas/conta/{conta['id']}/pagar", {"pagamentos": [{"forma": "pix", "valorCents": falta}], "fechar": True})
print("4 pagar   ", st, (r or {}).get("statusMessage", "ok"))
print("5 saída   ", passa("saida").get("display"))
