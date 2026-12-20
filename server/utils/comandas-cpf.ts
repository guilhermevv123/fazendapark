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

/** Ingresso já comprado (site ou maquininha) por este CPF, do evento que está acontecendo. */
export interface IngressoDoCpf {
  id: string
  codigo: string
  orderId: string | null
  customerId: string | null
  evento: string
  /** quantos ingressos deste CPF, no evento de agora, ainda sem conta aberta (este incluso) */
  livres: number
}

/*
 * Entregar cartão (20/12/2026, pedido do dono: "se o CPF já tem ingresso comprado do evento que
 * está ativo lá no site, a gente já vincula"). O CPF pode estar no ingresso (titular) ou no
 * cadastro de quem comprou. Só pedido pago; ingresso cancelado/transferido não entra. Ingresso já
 * ligado a uma conta ABERTA fica de fora: com 3 ingressos no mesmo CPF, cada cartão pega um.
 * "Evento ativo" = status ativo e acontecendo de ontem a amanhã (o evento sem data também vale).
 */
const SQL_INGRESSO_DO_CPF = `
  SELECT t.id, t.code, t.order_id, o.customer_id, e.name AS evento,
         COUNT(*) OVER () AS livres
    FROM tickets t
    JOIN events e ON e.id = t.event_id
    LEFT JOIN orders o ON o.id = t.order_id
    LEFT JOIN customers cu ON cu.id = o.customer_id
   WHERE t.org_id = $1
     AND e.status = 'ativo' AND e.excluido_em IS NULL
     AND (e.starts_at IS NULL OR (e.starts_at <= now() + interval '1 day'
          AND COALESCE(e.ends_at, e.starts_at + interval '1 day') >= now() - interval '1 day'))
     AND t.status IN ('valido', 'usado')
     AND (t.order_id IS NULL OR o.status IN ('pago', 'estornado_parcial'))
     AND (regexp_replace(coalesce(t.holder_document, ''), '\\D', '', 'g') = $2
          OR regexp_replace(coalesce(cu.document, ''), '\\D', '', 'g') = $2)
     AND NOT EXISTS (SELECT 1 FROM comandas c WHERE c.org_id = t.org_id AND c.ticket_id = t.id AND c.situacao = 'aberta')
   ORDER BY (regexp_replace(coalesce(t.holder_document, ''), '\\D', '', 'g') = $2) DESC, e.starts_at NULLS LAST, t.issued_at, t.id
   LIMIT 1`

export async function ingressoDoCpf(orgId: string, documento: string): Promise<IngressoDoCpf | null> {
  const doc = String(documento ?? '').replace(/\D/g, '')
  if (doc.length !== 11) return null
  const r = await q1<any>(SQL_INGRESSO_DO_CPF, [orgId, doc])
  if (!r) return null
  return { id: r.id, codigo: r.code, orderId: r.order_id, customerId: r.customer_id, evento: r.evento, livres: Number(r.livres) }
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
