-- 063 — Item vendido por peso (17/12/2026, pedido do dono: "refeição ao peso, coloco o peso e já
-- atualiza automaticamente").
--
-- Com por_peso = true, o preco_cents do item é o PREÇO DO QUILO. Na maquininha o atendente
-- digita o peso do prato e o servidor calcula o valor (preço do kg × gramas ÷ 1000, arredondado
-- no centavo). A linha do pedido grava o valor já calculado em preco_cents com quantidade 1 —
-- assim todas as somas que já existem (conta, caixa, relatórios) continuam certas sem mudança —
-- e o peso em peso_gramas, para mostrar e conferir depois.
ALTER TABLE comanda_itens ADD COLUMN IF NOT EXISTS por_peso boolean NOT NULL DEFAULT false;
ALTER TABLE comanda_lancamento_itens ADD COLUMN IF NOT EXISTS peso_gramas integer
  CHECK (peso_gramas IS NULL OR peso_gramas BETWEEN 1 AND 50000);
