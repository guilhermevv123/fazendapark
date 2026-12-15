-- 061 — Comandas: dois níveis novos de maquininha (pedido do dono, 15/12/2026).
--
-- Cada maquininha fica logada num acesso só e faz uma função:
--   abertura → só abre conta (QR do ingresso + pulseira). Não lança pedido, não recebe.
--   balcao   → só lança pedido. Não abre conta, não recebe.
-- Os de antes (atendente, caixa, gerente) continuam iguais.

ALTER TABLE comanda_acessos DROP CONSTRAINT IF EXISTS comanda_acessos_nivel_check;
ALTER TABLE comanda_acessos ADD CONSTRAINT comanda_acessos_nivel_check
  CHECK (nivel IN ('abertura', 'balcao', 'atendente', 'caixa', 'gerente'));

-- O "Histórico" da maquininha (aba que substituiu "Hoje" no app): o que ESTE aparelho fez,
-- dia a dia. O aparelho já era gravado em cada linha (cabeçalho x-aparelho); faltava o índice.
CREATE INDEX IF NOT EXISTS comanda_historico_aparelho ON comanda_historico (org_id, aparelho, quando DESC)
  WHERE aparelho IS NOT NULL;
