-- 065 — Ingresso comprado na maquininha (20/12/2026, pedido do dono).
--
-- 1) Só as maquininhas marcadas vendem ingresso ("lança apenas na maquininha 8"). O gerente marca
--    no painel (Comandas → Configurações → Equipe e regras → Maquininhas). Nasce desligado em todas.
-- 2) O ingresso presencial é mais caro que o do site: "é R$ 10 mais caro". O acréscimo fica na
--    configuração das comandas e o gerente muda no painel. 0 = mesmo preço do site.
ALTER TABLE comanda_maquininhas ADD COLUMN IF NOT EXISTS vende_ingresso boolean NOT NULL DEFAULT false;
ALTER TABLE comanda_config ADD COLUMN IF NOT EXISTS acrescimo_presencial_cents integer NOT NULL DEFAULT 1000
  CHECK (acrescimo_presencial_cents BETWEEN 0 AND 100000);
