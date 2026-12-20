-- 064 — Tara do prato/pote nos itens vendidos ao quilo (20/12/2026, pedido do dono: "a tara do
-- prato a gente tem que configurar no sistema no computador").
--
-- Cada item ao quilo guarda o peso do recipiente dele (o pote do açaí pesa diferente do prato de
-- comida). Na maquininha o atendente digita o que a balança mostra; o app desconta a tara e o
-- valor sai do peso líquido. 0 = sem desconto (a balança já foi tarada).
ALTER TABLE comanda_itens ADD COLUMN IF NOT EXISTS tara_gramas integer NOT NULL DEFAULT 0
  CHECK (tara_gramas BETWEEN 0 AND 5000);
-- peso que a balança mostrou (com o prato), para conferir depois no painel. NULL em pedido antigo.
ALTER TABLE comanda_lancamento_itens ADD COLUMN IF NOT EXISTS peso_bruto_gramas integer
  CHECK (peso_bruto_gramas IS NULL OR peso_bruto_gramas BETWEEN 1 AND 55000);
