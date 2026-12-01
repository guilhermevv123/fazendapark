# Catraca de pulseira (Topdata Fit 4)

Regra: **entra** quem tem ingresso válido para hoje; **sai** só depois que o balcão deu baixa
na comanda (paga ou sem consumo). Quem decide é o sistema (`/api/catraca/*`); os programas
desta pasta só leem a pulseira, perguntam e mandam a catraca girar ou negar.

| Pasta | O que é |
|---|---|
| `ponte/` | **Programa oficial da portaria** (Windows). Comanda as catracas reais pela `EasyInner.dll` da Topdata (32 bits, pedir a quem vendeu a catraca; não vai pro Git). Instalação e configuração: `ponte/LEIA-ME.md`. |
| `simulador/` | Simulador da catraca + aba **Balcão** (lê a pulseira e dá baixa). Serve para testar tudo sem a catraca. Só Python padrão: `pythonw catraca.pyw`. |

No sistema:

- `db/058_catraca.sql` — tabela `catraca_passagens` (livro de passagens; leitura repetida devolve a mesma resposta).
- `server/api/catraca/passagem.post.ts` — decide entrada/saída de uma leitura.
- `server/api/catraca/girou.post.ts` — a ponte avisa se a pessoa girou ou desistiu.
- `server/api/catraca/lista.get.ts` — lista de quem pode entrar, para quando cair a internet.
- `server/api/catraca/manual.post.ts` — liberação na mão pelo gerente (motivo obrigatório).
- `server/api/catraca/eventos.get.ts` — eventos para o login de papel `portaria` escolher.
- `server/utils/catraca-pulseira.ts` — as regras (validade da baixa 18 h, visor 2×16, etc.).

Cada computador usa seu próprio `config.json` (copiar de `config.exemplo.json`). Ele não vai pro Git.
