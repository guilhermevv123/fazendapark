-- 062 — Maquininha sem login (15/12/2026, pedido do dono: "é maquininha, não precisa ter login").
--
-- O app da maquininha se cadastra sozinho na primeira vez que abre: sorteia um segredo, guarda
-- no aparelho e manda pra cá (o banco guarda só o hash). Ela nasce SEM DONO (org_id NULL) e sem
-- função, mostrando um código de 6 números grande na tela. O gerente digita esse código no
-- painel (Comandas → Configurações → Equipe e regras → Maquininhas), dá um nome e escolhe a
-- função; daí ela é da organização dele e atende. Sem o pareamento ela não faz nada: o endereço
-- do sistema é público e qualquer um com o APK chegaria até aqui.
CREATE TABLE IF NOT EXISTS comanda_maquininhas (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid REFERENCES organizations(id) ON DELETE CASCADE,
  -- o "tab-xxxxxx" que o app já manda em x-aparelho (o histórico da maquininha é por ele)
  aparelho       text NOT NULL CHECK (length(aparelho) BETWEEN 1 AND 40),
  token_hash     text NOT NULL UNIQUE,
  -- o código que aparece grande na tela da maquininha enquanto não foi liberada
  codigo         text NOT NULL CHECK (codigo ~ '^[0-9]{6}$'),
  nome           text NOT NULL CHECK (length(nome) BETWEEN 2 AND 60),
  modelo         text CHECK (modelo IS NULL OR length(modelo) <= 80),
  nivel          text CHECK (nivel IN ('abertura', 'balcao', 'atendente', 'caixa', 'gerente')),
  liberada_por   uuid REFERENCES users(id),
  liberada_em    timestamptz,
  desativada_em  timestamptz,
  desativada_por uuid REFERENCES users(id),
  criado_em      timestamptz NOT NULL DEFAULT now(),
  ultimo_uso_em  timestamptz,
  -- liberada = tem dono, função E quem liberou (as tabelas da comanda pedem um usuário)
  CHECK ((nivel IS NULL) = (liberada_por IS NULL)),
  CHECK ((nivel IS NULL) = (org_id IS NULL))
);

CREATE INDEX IF NOT EXISTS comanda_maquininhas_org_idx ON comanda_maquininhas (org_id, criado_em DESC);
-- o código só precisa ser único entre as que ainda esperam o pareamento
CREATE UNIQUE INDEX IF NOT EXISTS comanda_maquininhas_codigo_livre
  ON comanda_maquininhas (codigo) WHERE org_id IS NULL;
