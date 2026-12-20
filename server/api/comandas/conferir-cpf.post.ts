/**
 * POST /api/comandas/conferir-cpf — Entregar cartão, antes de encostar o cartão (19/12/2026).
 *
 * `{ documento, nascimento }`: confere o CPF (dígitos) e se a data de nascimento bate com o
 * cadastro do cliente. Assim o atendente descobre o erro ANTES de encostar o cartão.
 * A mesma conferência roda de novo no /abrir (não dá pra pular). Nada é gravado aqui.
 *
 * `ingresso` (20/12/2026): o CPF já tem ingresso do evento de hoje (comprado no site ou na
 * maquininha)? A tela avisa e o /abrir liga a conta a ele.
 */
import { exigirFuncao } from '../../utils/comandas'
import { conferirCpfDoCartao, ingressoDoCpf } from '../../utils/comandas-cpf'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  const b = (await readBody<{ documento?: string; nascimento?: string }>(event)) ?? {}
  const r = await conferirCpfDoCartao(c.orgId, b.documento, b.nascimento)
  const t = await ingressoDoCpf(c.orgId, r.documento)
  return { ok: true, menor: r.menor, ingresso: t ? { codigo: t.codigo, evento: t.evento, livres: t.livres } : null }
})
