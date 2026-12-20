/**
 * POST /api/comandas/limite — "Ajustar limite" do menu da maquininha (pedido do dono, 20/12/2026).
 *
 * `{ comandaId, limiteCents }`. Encosta o cartão, vê o limite e o gasto, digita o novo valor.
 * Qualquer maquininha liberada pode (o dono quer o botão no menu de todas). Não deixa o limite
 * ficar ABAIXO do que a conta já gastou: ali o cliente travaria sem ter como pagar o que deve.
 * 0 = sem limite. Vai para a linha do tempo da conta ("Limite R$ 700,00 → R$ 1.000,00").
 */
import { ctx, reaisTexto, recusa, registrar, resumoDaComanda } from '../../utils/comandas'
import { tx } from '../../utils/db'

const TETO = 10_000_000 // R$ 100.000,00

export default defineEventHandler(async (event) => {
  const c = ctx(event)
  const b = (await readBody<{ comandaId?: string; limiteCents?: number }>(event)) ?? {}
  const id = String(b.comandaId ?? '')
  const novo = Math.trunc(Number(b.limiteCents))
  if (!id) recusa('Encoste o cartão primeiro.', 'conta')
  if (!Number.isInteger(novo) || novo < 0 || novo > TETO) recusa('Limite inválido.', 'limite')
  await tx(async (cl) => {
    const conta = (await cl.query(`SELECT id, situacao, limite_cents FROM comandas WHERE org_id = $1 AND id = $2 FOR UPDATE`, [c.orgId, id])).rows[0]
    if (!conta) recusa('Conta não encontrada.', 'conta')
    if (conta.situacao !== 'aberta') recusa('Esta conta já foi fechada.', 'fechada')
    const r = await resumoDaComanda(c.orgId, id, cl)
    const gasto = r?.totalCents ?? 0
    if (novo > 0 && novo < gasto) recusa(`O limite não pode ficar abaixo do que já foi gasto (${reaisTexto(gasto)}).`, 'abaixo_do_gasto', { gastoCents: gasto })
    if (Number(conta.limite_cents) === novo) return
    await cl.query(`UPDATE comandas SET limite_cents = $2 WHERE id = $1`, [id, novo])
    await registrar(cl, c, {
      comandaId: id, acao: 'limite',
      descricao: `Limite ${Number(conta.limite_cents) ? reaisTexto(Number(conta.limite_cents)) : 'sem limite'} → ${novo ? reaisTexto(novo) : 'sem limite'} (Ajustar limite)`,
    })
  })
  const conta = await resumoDaComanda(c.orgId, id)
  return { ok: true, conta }
})
