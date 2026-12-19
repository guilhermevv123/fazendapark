/**
 * Entregar cartão (19/12/2026, pedido do dono): o CPF é conferido com a data de nascimento.
 *
 * - CPF: os 2 dígitos verificadores precisam bater (pega número digitado errado).
 * - Data de nascimento: precisa existir, não pode estar no futuro nem ter mais de 120 anos.
 * - CPF × nascimento: se o CPF já é cliente do parque (comprou ingresso) e o cadastro tem a data
 *   de nascimento, a data digitada tem que ser a mesma. Se o cadastro não tem a data, passa.
 *
 * O que isto NÃO faz: consultar a Receita Federal. Isso exige um serviço pago (ex.: Serpro).
 */
import { cpfValido, idadeEm, nascimentoLimpo, recusa } from './comandas'
import { q1 } from './db'

export interface CpfConferido {
  documento: string
  nascimento: string
  menor: boolean
  cliente: { id: string; email: string } | null
}

export async function conferirCpfDoCartao(orgId: string, documento: unknown, nascimento: unknown): Promise<CpfConferido> {
  const doc = cpfValido(documento)
  if (!doc) recusa(documento ? 'CPF inválido. Confira os 11 números.' : 'Digite o CPF.', 'documento')
  if (!nascimento) recusa('Digite a data de nascimento.', 'nascimento')
  const nasc = nascimentoLimpo(nascimento)
  if (!nasc) recusa('Data de nascimento inválida. Use dia/mês/ano, ex.: 25/03/1990.', 'nascimento')

  const cliente = await q1<{ id: string; email: string; nascimento: string | null }>(
    `SELECT cu.id, cu.email, cu.birth_date::text AS nascimento FROM customers cu
      WHERE cu.org_id = $1 AND regexp_replace(coalesce(cu.document, ''), '\\D', '', 'g') = $2
      ORDER BY (cu.birth_date IS NOT NULL) DESC,
               (SELECT max(o.created_at) FROM orders o WHERE o.customer_id = cu.id) DESC NULLS LAST, cu.created_at DESC
      LIMIT 1`, [orgId, doc!.replace(/\D/g, '')])
  if (cliente?.nascimento && cliente.nascimento !== nasc) {
    recusa('A data de nascimento não confere com este CPF. Confira o CPF e a data com o cliente.', 'cpf_nascimento')
  }
  return {
    documento: doc!,
    nascimento: nasc!,
    menor: idadeEm(nasc!) < 18,
    cliente: cliente ? { id: cliente.id, email: cliente.email } : null,
  }
}
