-- 058 — Catraca de pulseira (Topdata Fit 4): o livro de passagens.
--
-- Toda leitura que a ponte do portão manda vira uma linha aqui, liberada ou negada, com a
-- resposta que a catraca recebeu. Serve pra três coisas:
--   1. repetir a MESMA leitura (a ponte reenvia quando a rede engasga) devolve a mesma
--      resposta, sem contar duas vezes (`leitura_id` nasce na ponte);
--   2. a saída: quem já saiu depois da baixa não sai de novo com a mesma pulseira;
--   3. a catraca liberou mas a pessoa desistiu e não girou (`girou = false`): a entrada
--      dela não foi gasta de verdade.
-- Leituras feitas com a internet fora chegam depois (`offline = true`, `lida_em` = a hora
-- real da passagem). Só tabela nova: nada das tabelas existentes muda.

CREATE TABLE IF NOT EXISTS catraca_passagens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id     uuid REFERENCES events(id) ON DELETE SET NULL,
  leitura_id   text NOT NULL CHECK (length(leitura_id) BETWEEN 8 AND 80),
  uid          text NOT NULL,
  pulseira_id  uuid REFERENCES comanda_pulseiras(id) ON DELETE SET NULL,
  comanda_id   uuid REFERENCES comandas(id) ON DELETE SET NULL,
  sentido      text NOT NULL CHECK (sentido IN ('entrada', 'saida')),
  acao         text NOT NULL CHECK (acao IN ('liberar_entrada', 'liberar_saida', 'negar')),
  motivo       text,
  resposta     jsonb NOT NULL,
  -- null = a ponte ainda não disse; false = liberou e ninguém passou (desistência)
  girou        boolean,
  portao       text,
  device_id    text,
  offline      boolean NOT NULL DEFAULT false,
  -- liberada na mão pelo gerente na ponte (botão "Liberar giro"), com o motivo
  manual       boolean NOT NULL DEFAULT false,
  lida_em      timestamptz NOT NULL DEFAULT now(),
  registrada_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, leitura_id)
);
CREATE INDEX IF NOT EXISTS catraca_passagens_comanda ON catraca_passagens (comanda_id, lida_em DESC);
CREATE INDEX IF NOT EXISTS catraca_passagens_evento ON catraca_passagens (org_id, event_id, lida_em DESC);
