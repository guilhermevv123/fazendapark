/**
 * POST /api/comandas/segunda-via — acha a conta de quem perdeu o cartão (25/12/2026, dono).
 *
 * `{ documento }`: as contas ABERTAS desse CPF, de qualquer dia. É POST para o CPF não ficar em
 * endereço nem em registro de acesso. Só procura: a troca em si é a correção `trocar_pulseira` da
 * conta (o cartão velho é bloqueado e o novo entra na MESMA conta, com consumo, limite e histórico).
 */
import { cpfValido, exigirNivel, recusa, resumoDaLinha, SQL_RESUMO } from '../../utils/comandas'
import { q, q1 } from '../../utils/db'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = exigirNivel(event, 'caixa')
  const cpf = cpfValido((await readBody<{ documento?: string }>(event))?.documento)
  if (!cpf) recusa('CPF inválido. Confira os 11 números.', 'cpf')
  const contas = await q<any>(
    `${SQL_RESUMO} WHERE c.org_id = $1 AND c.responsavel_documento = $2 AND c.situacao = 'aberta'
      ORDER BY c.aberta_em DESC LIMIT 20`, [c.orgId, cpf])
  if (contas.length) return { contas: contas.map(resumoDaLinha), ultima: null }
  // não achou aberta: diz se já fechou (senão o atendente fica sem saber se errou o CPF)
  const fechada = await q1<any>(
    `SELECT numero, nome, fechada_em FROM comandas
      WHERE org_id = $1 AND responsavel_documento = $2 AND situacao <> 'juntada' ORDER BY aberta_em DESC LIMIT 1`, [c.orgId, cpf])
  return { contas: [], ultima: fechada ? { numero: Number(fechada.numero), nome: fechada.nome, fechadaEm: fechada.fechada_em } : null }
})
