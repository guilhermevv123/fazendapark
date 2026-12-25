/**
 * POST /api/comandas/devolver-ingresso — devolve UM ingresso vendido na maquininha (25/12/2026,
 * dono: pelo código de 6 números do papel). `{ ingressoId, motivo }`. Só caixa e gerente.
 *
 * Tudo num commit só, na mesma ordem de travas do cancelamento do balcão (turno → pedido → ingressos):
 *   1. o ingresso morre e a entrada que a venda deu é desfeita (a contagem de público volta);
 *   2. o estoque volta;
 *   3. o dinheiro sai do caixa: `refunded_cents` do pedido (o caixa do turno já conta total − devolvido).
 *      Sobrou ingresso na venda → `estornado_parcial`; era o último → `cancelado`;
 *   4. o rastro: a linha em `pos_sale_cancellations` (aparece na Conferência de caixa) e a auditoria.
 * Combo devolve inteiro. O dinheiro quem devolve é a pessoa: `aviso` diz como.
 */
import { exigirFuncao, nivelCobre, reaisTexto, recusa, texto } from '../../utils/comandas'
import { SQL_TRAVA_INGRESSOS_DA_VENDA, SQL_TRAVA_TURNO_ABERTO } from '../../utils/caixa'
import { tx } from '../../utils/db'

const EH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'receber')
  if (!nivelCobre(c.nivel, 'caixa')) recusa('Só o caixa ou o gerente devolve ingresso.', 'nivel')
  const b = (await readBody<{ ingressoId?: string; motivo?: string }>(event)) ?? {}
  const ingressoId = String(b.ingressoId ?? '')
  const motivo = texto(b.motivo, 200) ?? ''
  if (!EH_UUID.test(ingressoId)) recusa('Escolha o ingresso de novo.', 'ingresso')
  if (motivo.length < 3) recusa('Escolha o motivo da devolução.', 'motivo')

  const feito = await tx(async (cl) => {
    // só ingresso desta organização, vendido numa maquininha, hoje
    const v = (await cl.query(
      `SELECT o.id AS order_id, o.event_id, o.pos_shift_id, p.name AS ponto
         FROM tickets t JOIN orders o ON o.id = t.order_id
         JOIN pos_shifts s ON s.id = o.pos_shift_id
         JOIN pos_terminals p ON p.id = s.terminal_id AND p.location = 'Maquininha'
        WHERE t.id = $1 AND o.org_id = $2
          AND o.created_at >= date_trunc('day', now() AT TIME ZONE 'America/Bahia') AT TIME ZONE 'America/Bahia'`,
      [ingressoId, c.orgId])).rows[0]
    if (!v) recusa('Ingresso não encontrado entre as vendas de hoje das maquininhas.', 'ingresso')
    if ((await cl.query(SQL_TRAVA_TURNO_ABERTO, [v.pos_shift_id])).rowCount !== 1) {
      recusa('O caixa desta venda já foi fechado. Quem devolve agora é o financeiro, no painel.', 'caixa_fechado')
    }
    const o = (await cl.query(
      `SELECT code, status, total_cents, refunded_cents, payment_method, asaas_payment_id, mp_payment_id
         FROM orders WHERE id = $1 FOR UPDATE`, [v.order_id])).rows[0]
    if (!['pago', 'estornado_parcial'].includes(o.status)) recusa('Este ingresso já foi devolvido.', 'ja_devolvido')
    // cobrança que passou pela plataforma tem de ser estornada lá: não é o caso da maquininha
    if (o.asaas_payment_id || o.mp_payment_id) recusa('Esta venda foi paga pelo site. Quem devolve é o financeiro, no painel.', 'gateway')

    await cl.query(SQL_TRAVA_INGRESSOS_DA_VENDA, [v.order_id])
    // o ingresso escolhido e, se for combo, as outras partes dele
    const partes = (await cl.query(
      `SELECT t.id, t.status, t.lot_id, t.ticket_type_id, i.unit_total_cents AS valor
         FROM tickets t JOIN order_items i ON i.id = t.order_item_id
        WHERE t.order_id = $1 AND (t.id = $2 OR t.combo_group = (SELECT combo_group FROM tickets WHERE id = $2))`,
      [v.order_id, ingressoId])).rows
    const vivas = partes.filter((t: any) => t.status !== 'cancelado')
    if (!vivas.length) recusa('Este ingresso já foi devolvido.', 'ja_devolvido')
    const ids = vivas.map((t: any) => t.id)
    const entradas = (await cl.query(`DELETE FROM entries WHERE ticket_id = ANY($1::uuid[])`, [ids])).rowCount ?? 0
    await cl.query(
      `UPDATE tickets SET status = 'cancelado', canceled_at = now(), checked_in_at = NULL, checked_in_by = NULL
        WHERE id = ANY($1::uuid[])`, [ids])

    await cl.query(`UPDATE lots SET sold = GREATEST(sold - 1, 0) WHERE id = $1`, [vivas[0].lot_id])
    if (vivas[0].ticket_type_id) {
      await cl.query(`UPDATE ticket_types SET sold = GREATEST(sold - 1, 0) WHERE id = $1`, [vivas[0].ticket_type_id])
    }

    const restam = Number((await cl.query(
      `SELECT count(*)::int AS n FROM tickets WHERE order_id = $1 AND status <> 'cancelado'`, [v.order_id])).rows[0].n)
    const saldo = Number(o.total_cents) - Number(o.refunded_cents)
    // o último devolve o que sobrou (nunca mais do que foi pago)
    const valorCents = restam === 0 ? saldo : Math.min(Number(vivas[0].valor), saldo)
    if (restam === 0) {
      await cl.query(
        `UPDATE orders SET status = 'cancelado', canceled_at = now(), refunded_at = now(), refunded_cents = total_cents
          WHERE id = $1`, [v.order_id])
    } else if (valorCents > 0) {
      await cl.query(
        `UPDATE orders SET status = 'estornado_parcial', refunded_at = now(), refunded_cents = refunded_cents + $2
          WHERE id = $1`, [v.order_id, valorCents])
    }

    // UMA linha por venda (o banco exige): a 2ª devolução da mesma venda soma nela. O detalhe de cada
    // devolução fica na auditoria, logo abaixo.
    const dinheiro = o.payment_method === 'dinheiro'
    await cl.query(
      `INSERT INTO pos_sale_cancellations
         (org_id, event_id, order_id, shift_id, amount_cents, payment_method, from_drawer, tickets_canceled, reason, gateway_refund, by_user)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'nao_aplica',$10)
       ON CONFLICT (order_id) DO UPDATE
         SET amount_cents = pos_sale_cancellations.amount_cents + EXCLUDED.amount_cents,
             tickets_canceled = pos_sale_cancellations.tickets_canceled + EXCLUDED.tickets_canceled,
             from_drawer = pos_sale_cancellations.from_drawer OR EXCLUDED.from_drawer,
             reason = CASE WHEN strpos(pos_sale_cancellations.reason, EXCLUDED.reason) > 0 THEN pos_sale_cancellations.reason
                           ELSE left(pos_sale_cancellations.reason || ' + ' || EXCLUDED.reason, 400) END,
             at = now(), by_user = EXCLUDED.by_user`,
      [c.orgId, v.event_id, v.order_id, v.pos_shift_id, valorCents, o.payment_method, dinheiro && valorCents > 0, ids.length, motivo, c.usuarioId])
    await cl.query(
      `INSERT INTO audit_log (org_id, user_id, entity, entity_id, action, after)
       VALUES ($1,$2,'order',$3,'ingresso_devolvido_maquininha',$4::jsonb)`,
      [c.orgId, c.usuarioId, v.order_id, JSON.stringify({
        pedido: o.code, ponto: v.ponto, forma: o.payment_method, valorCents, ingressos: ids, entradasDesfeitas: entradas,
        restamNaVenda: restam, motivo, por: c.maquininhaId ? `Maquininha ${c.nome}` : c.nome,
      })])
    return { valorCents, forma: String(o.payment_method ?? ''), pessoas: ids.length }
  })

  const valor = reaisTexto(feito.valorCents)
  const aviso = feito.valorCents <= 0 ? 'Era grátis: não tem dinheiro a devolver.'
    : feito.forma === 'dinheiro' ? `Devolva ${valor} em dinheiro ao cliente.`
      : feito.forma === 'pix' ? `Faça um Pix de ${valor} para o cliente.`
        : `Cancele ${valor} no cartão do cliente, na máquina de cartão.`
  return { ok: true, ...feito, aviso }
})
