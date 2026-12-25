-- 067 (25/12/2026, pedido do dono): Pix com QR Code na maquininha, na venda avulsa.
-- Uma linha por QR gerado no Asaas (QR estático com valor, para UM pagamento, que vence sozinho).
-- O pedido e os preços ficam guardados aqui: se a maquininha desligar com o cliente pagando, a
-- varredura de minuto registra a venda do mesmo jeito.
CREATE TABLE IF NOT EXISTS comanda_pix (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  -- o idLocal do pedido: a venda é uma só, mesmo com vários QR gerados para ela
  id_local     text NOT NULL,
  valor_cents  bigint NOT NULL CHECK (valor_cents > 0),
  pedido       jsonb NOT NULL,
  -- preço de cada item na hora do QR: é por ele que a venda entra, mesmo se o cardápio mudar no meio
  precos       jsonb NOT NULL,
  -- quem atendeu (a venda pode ser registrada pela varredura, sem a maquininha na linha)
  contexto     jsonb NOT NULL,
  qr_id        text NOT NULL UNIQUE,
  copia_cola   text NOT NULL,
  situacao     text NOT NULL DEFAULT 'esperando' CHECK (situacao IN ('esperando', 'pago', 'cancelado', 'expirado', 'erro')),
  payment_id   text,
  comanda_id   uuid REFERENCES comandas(id) ON DELETE SET NULL,
  erro         text,
  criado_em    timestamptz NOT NULL DEFAULT now(),
  expira_em    timestamptz NOT NULL,
  pago_em      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS comanda_pix_um_esperando ON comanda_pix (org_id, id_local) WHERE situacao = 'esperando';
CREATE INDEX IF NOT EXISTS comanda_pix_varredura ON comanda_pix (expira_em) WHERE situacao IN ('esperando', 'cancelado', 'expirado');
ALTER TABLE comanda_pix ENABLE ROW LEVEL SECURITY;
