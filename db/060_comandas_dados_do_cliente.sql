-- 060 — Comandas: endereço e data de nascimento de quem abre a conta (pedido do dono, 08/12/2026).
--
-- Abrir conta sem ingresso passa a pedir nome, WhatsApp, CPF, endereço e data de nascimento.
-- A idade sai da data: menor de 18 marca a conta como de menor (sem bebida alcoólica).
-- Só colunas novas e opcionais: contas antigas continuam como estão.

ALTER TABLE comandas ADD COLUMN IF NOT EXISTS responsavel_endereco text CHECK (responsavel_endereco IS NULL OR length(responsavel_endereco) <= 300);
ALTER TABLE comandas ADD COLUMN IF NOT EXISTS nascimento date;
