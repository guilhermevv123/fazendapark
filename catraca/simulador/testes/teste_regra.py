# Teste da regra da catraca (27/11): só sai com baixa no balcão. Banco LOCAL de teste.
# Rode depois de zerar os dados (node dados-catraca.mjs). Sai com código 1 se algum caso falhar.
import json, sys, uuid, urllib.request, urllib.error
from http.cookiejar import CookieJar

B = "http://localhost:3105"
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))


def chamar(m, c, corpo=None, opener=None):
    r = urllib.request.Request(B + c, data=json.dumps(corpo).encode() if corpo is not None else None, method=m,
                               headers={"content-type": "application/json", "origin": B})
    try:
        with (opener or op).open(r) as x:
            return x.status, json.loads(x.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except Exception:
            return e.code, None


falhas = []


def confere(nome, cond, extra=""):
    print(("OK   " if cond else "FALHOU ") + nome + (f"  [{extra}]" if extra else ""))
    if not cond:
        falhas.append(nome)


chamar("POST", "/api/auth/entrar", {"email": "dono@fazendapark.com.br", "senha": "diamond123"})
ev = [e for e in chamar("GET", "/api/admin/eventos")[1] if e.get("slug") == "conquista-park-4-edicao"][0]["id"]
card = chamar("GET", "/api/comandas/cardapio")[1]
cerv = [i for i in card["itens"] if i["nome"] == "Cerveja lata"][0]


def passa(uid, sentido, leitura=None):
    leitura = leitura or uuid.uuid4().hex
    st, r = chamar("POST", "/api/catraca/passagem",
                   {"leituraId": leitura, "uid": uid, "sentido": sentido, "eventId": ev, "portao": "teste"})
    return st, r or {}, leitura


def baixa(uid, pix_cents=None):
    """O que a moça do balcão faz: lê a pulseira e fecha a comanda (paga o que falta)."""
    conta = chamar("GET", f"/api/comandas/pulseira/{uid}")[1]["conta"]
    st, c = chamar("GET", f"/api/comandas/conta/{conta['id']}")
    falta = c.get("faltaCents", c.get("conta", {}).get("faltaCents")) or 0
    pg = [{"forma": "pix", "valorCents": falta}] if falta > 0 else []
    return chamar("POST", f"/api/comandas/conta/{conta['id']}/pagar", {"pagamentos": pg, "fechar": True})


MARIA, ANA, C1, C2, PEDRO = "0000001001", "0000001002", "2012034017", "0110264695", "0000001003"

# 0) Lista pra quando a internet cair: quem pode entrar AGORA (o de amanhã fica de fora)
st, l = chamar("GET", f"/api/catraca/lista?eventId={ev}")
uids = {p["uid"] for p in (l or {}).get("pulseiras", [])}
confere("Lista offline traz quem pode entrar hoje", st == 200 and {MARIA, ANA, C1, C2} <= uids, sorted(uids))
confere("Lista offline não traz o ingresso de amanhã", PEDRO not in uids)

# 1) Maria: entra, tenta sair sem baixa, baixa sem consumo, sai, não sai de novo
st, r, lid = passa(MARIA, "entrada")
confere("Maria entra", r.get("acao") == "liberar_entrada", r.get("display"))
st, r2, _ = passa(MARIA, "entrada", lid)
confere("Mesma leitura reenviada devolve a mesma resposta", r2.get("acao") == "liberar_entrada" and r2.get("repetida"), r2.get("display"))
st, r, _ = passa(MARIA, "entrada")
confere("Maria de novo: já entrou", r.get("acao") == "negar" and "JA ENTROU" in r["display"][0], r.get("display"))
st, r, _ = passa(MARIA, "saida")
confere("Maria sai sem baixa (sem consumo): nega, passe no balcão", r.get("acao") == "negar" and r.get("motivo") == "sem_baixa", r.get("display"))
st, b = baixa(MARIA)
confere("Balcão dá baixa na comanda sem consumo", st == 200, (b or {}).get("statusMessage", ""))
st, r, _ = passa(MARIA, "saida")
confere("Maria sai depois da baixa", r.get("acao") == "liberar_saida", r.get("display"))
st, r, _ = passa(MARIA, "saida")
confere("Maria de novo na saída: já saiu", r.get("acao") == "negar" and r.get("motivo") == "ja_saiu", r.get("display"))

# 2) Cartão 1: entra, consome, saída nega com valor, baixa paga, sai
passa(C1, "entrada")
chamar("POST", "/api/comandas/pedidos", {"pedidos": [{"idLocal": str(uuid.uuid4()), "uid": C1,
       "pontoId": card["pontos"][0]["id"], "cliente": "teste", "itens": [{"itemId": cerv["id"], "quantidade": 2}]}]})
st, r, _ = passa(C1, "saida")
confere("Cartão 1 com consumo: nega mostrando o valor", r.get("acao") == "negar" and r.get("faltaCents", 0) > 0, r.get("display"))
st, b = baixa(C1)
confere("Balcão recebe e dá baixa", st == 200, (b or {}).get("statusMessage", ""))
st, r, lid = passa(C1, "saida")
confere("Cartão 1 sai depois da baixa", r.get("acao") == "liberar_saida", r.get("display"))

# 3) Desistência: liberou a saída e ninguém girou → a baixa continua valendo
st, g = chamar("POST", "/api/catraca/girou", {"leituraId": lid, "girou": False})
confere("Ponte avisa que não girou", st == 200 and g.get("girou") is False, g)
st, r, _ = passa(C1, "saida")
confere("Depois da desistência, sai de novo", r.get("acao") == "liberar_saida", r.get("display"))

# 4) Desistência na entrada: liberou e não girou → pode tentar de novo
st, r, lid = passa(C2, "entrada")
chamar("POST", "/api/catraca/girou", {"leituraId": lid, "girou": False})
st, r, _ = passa(C2, "entrada")
confere("Cartão 2 desistiu na entrada e entra de novo", r.get("acao") == "liberar_entrada", r.get("display"))

# 5) Ana: deve no bar, não sai
passa(ANA, "entrada")
st, r, _ = passa(ANA, "saida")
confere("Ana deve no bar: nega", r.get("acao") == "negar" and r.get("faltaCents", 0) > 0, r.get("display"))

# 6) Barrados
for uid, nome, motivo in ((PEDRO, "Pedro, ingresso de amanhã", "fora_da_sessao"),
                          ("0000001004", "Bloqueada", "bloqueada"),
                          ("0000001005", "Sem ingresso", "sem_ingresso"),
                          ("9999999999", "Desconhecida", "nao_cadastrada")):
    st, r, _ = passa(uid, "entrada")
    confere(f"{nome}: nega", r.get("acao") == "negar" and r.get("motivo") == motivo, (r.get("motivo"), r.get("display")))
st, r, _ = passa("9999999999", "saida")
confere("Desconhecida na saída: nega", r.get("acao") == "negar", r.get("display"))
st, r, _ = passa("ab", "entrada")
confere("Leitura com lixo: nega sem erro", st == 200 and r.get("acao") == "negar", (st, r.get("display")))

# 7) Lista pra quando a internet cair
# (roda antes de todo mundo entrar: a lista é de quem AINDA pode entrar hoje)

st, l = chamar("GET", f"/api/catraca/lista?eventId={ev}")
uids = {p["uid"] for p in (l or {}).get("pulseiras", [])}
confere("Lista offline não traz quem já entrou", not ({MARIA, C1, C2, ANA} & uids), sorted(uids))

# 8) Leitura feita sem internet chega depois e fica no livro
st, r, _ = passa(ANA, "saida")
st, r = chamar("POST", "/api/catraca/passagem", {"leituraId": uuid.uuid4().hex, "uid": C2, "sentido": "saida",
               "eventId": ev, "offline": True, "lidaEm": "2020-01-01T10:00:00Z"})
confere("Leitura offline com hora absurda é aceita (hora vira agora)", st == 200 and "acao" in (r or {}), st)

# 9) Liberação manual do gerente
st, r = chamar("POST", "/api/catraca/manual", {"leituraId": uuid.uuid4().hex, "sentido": "saida", "eventId": ev, "motivo": "criança no colo"})
confere("Gerente libera na mão com motivo", st == 200 and r.get("acao") == "liberar_saida", r.get("display") if r else st)
st, r = chamar("POST", "/api/catraca/manual", {"leituraId": uuid.uuid4().hex, "sentido": "saida", "eventId": ev, "motivo": ""})
confere("Sem motivo não libera", st == 400, st)

# 10) Erros de entrada
st, r = chamar("POST", "/api/catraca/passagem", {"uid": C2})
confere("Corpo inválido: 400", st == 400, st)
anon = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
st, r = chamar("POST", "/api/catraca/passagem", {"leituraId": uuid.uuid4().hex, "uid": C2, "sentido": "entrada", "eventId": ev}, anon)
confere("Sem login: recusa", st in (401, 403), st)

print()
print("TODOS OS CASOS OK" if not falhas else f"{len(falhas)} FALHA(S): {falhas}")
sys.exit(1 if falhas else 0)
