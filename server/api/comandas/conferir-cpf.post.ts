/**
 * POST /api/comandas/conferir-cpf — Entregar cartão, antes de encostar o cartão (19/12/2026).
 *
 * `{ documento, nascimento }`: confere o CPF (dígitos) e se a data de nascimento bate com o
 * cadastro do cliente. Assim o atendente descobre o erro ANTES de encostar o cartão.
 * A mesma conferência roda de novo no /abrir (não dá pra pular). Nada é gravado aqui.
 */
import { exigirFuncao } from '../../utils/comandas'
import { conferirCpfDoCartao } from '../../utils/comandas-cpf'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  const b = (await readBody<{ documento?: string; nascimento?: string }>(event)) ?? {}
  const r = await conferirCpfDoCartao(c.orgId, b.documento, b.nascimento)
  return { ok: true, menor: r.menor }
})
