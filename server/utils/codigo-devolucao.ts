/**
 * O código de 6 números impresso no papel de cada ingresso vendido na maquininha (25/12/2026, dono:
 * "cada ingresso vai ter um códigozinho… devolução, vai lá em Abrir conta, Devolver ingresso").
 *
 * Sai do próprio id do ingresso (não é coluna, não tem o que preencher): o mesmo ingresso dá sempre
 * o mesmo código. Dois ingressos do dia PODEM cair no mesmo número (1 milhão de códigos): por isso
 * a busca devolve uma lista e a pessoa confirma pela hora, tipo e valor. Não é segredo nem libera
 * entrada: só acha a venda, e quem devolve é o caixa ou o gerente.
 */
import { createHash } from 'node:crypto'

export function codigoDeDevolucao(ticketId: string): string {
  const n = parseInt(createHash('md5').update(ticketId).digest('hex').slice(0, 8), 16)
  return String(n % 1_000_000).padStart(6, '0')
}
/** a mesma conta no banco; `id` = a coluna uuid do ingresso */
export const sqlCodigoDeDevolucao = (id: string) =>
  `lpad(((('x' || substr(md5(${id}::text), 1, 8))::bit(32)::bigint) % 1000000)::text, 6, '0')`
