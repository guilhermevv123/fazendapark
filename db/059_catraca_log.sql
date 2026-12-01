-- 059 — Catraca: o diário da ponte do portão, para acompanhar e resolver de longe.
--
-- A ponte (programa da portaria) manda, a cada poucos segundos:
--   * o estado dela (`catraca_aparelhos`, uma linha por computador): online ou não, evento
--     escolhido, quantas leituras estão guardadas sem internet e como está cada catraca;
--   * as linhas do diário (`catraca_log`): conectou, caiu, leu, liberou, negou, girou, erro…
-- `catraca_comandos` é o caminho de volta: o dono pede no painel ("reconectar as catracas",
-- "baixar a lista de novo") e a ponte pega na próxima vez que mandar o diário.
-- Só tabelas novas: nada das existentes muda.

CREATE TABLE IF NOT EXISTS catraca_aparelhos (
  org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id      text NOT NULL CHECK (length(device_id) BETWEEN 1 AND 80),
  versao         text,
  estado         jsonb NOT NULL DEFAULT '{}'::jsonb,
  ultimo_contato timestamptz NOT NULL DEFAULT now(),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, device_id)
);

CREATE TABLE IF NOT EXISTS catraca_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id   text NOT NULL,
  -- id da linha gerado na ponte: reenviar o mesmo lote não duplica
  linha_id    text NOT NULL CHECK (length(linha_id) BETWEEN 8 AND 80),
  nivel       text NOT NULL CHECK (nivel IN ('info', 'aviso', 'erro')),
  tipo        text NOT NULL,
  catraca     text,
  mensagem    text NOT NULL,
  dados       jsonb,
  ocorrido_em timestamptz NOT NULL,
  recebido_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, linha_id)
);
CREATE INDEX IF NOT EXISTS catraca_log_recentes ON catraca_log (org_id, ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS catraca_log_erros ON catraca_log (org_id, ocorrido_em DESC) WHERE nivel <> 'info';

CREATE TABLE IF NOT EXISTS catraca_comandos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  device_id   text NOT NULL,
  comando     text NOT NULL CHECK (comando IN ('reconectar', 'baixar_lista', 'enviar_log_completo')),
  pedido_por  uuid,
  pedido_em   timestamptz NOT NULL DEFAULT now(),
  entregue_em timestamptz
);
CREATE INDEX IF NOT EXISTS catraca_comandos_pendentes ON catraca_comandos (org_id, device_id) WHERE entregue_em IS NULL;
