-- 066 (20/12/2026, pedido do dono): todo cartão/pulseira nasce com R$ 700,00 de limite.
-- Antes era 0 (sem limite). Só troca quem ainda estava em "sem limite"; quem o gerente já
-- tinha posto um valor fica como está. Contas já abertas não mudam (o "Ajustar limite" muda).
ALTER TABLE comanda_config ALTER COLUMN limite_padrao_cents SET DEFAULT 70000;
UPDATE comanda_config SET limite_padrao_cents = 70000 WHERE limite_padrao_cents = 0;
