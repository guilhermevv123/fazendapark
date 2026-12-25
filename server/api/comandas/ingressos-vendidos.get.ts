/**
 * GET /api/comandas/ingressos-vendidos?codigo=482913 — os ingressos vendidos HOJE nas maquininhas,
 * pra devolver (25/12/2026, dono). Com `codigo` (6 números do papel) só os dele; sem, os últimos.
 * Combo é UMA linha (devolve inteiro). Só caixa e gerente.
 */
import { exigirFuncao, nivelCobre, recusa } from '../../utils/comandas'
import { sqlCodigoDeDevolucao } from '../../utils/codigo-devolucao'
import { q } from '../../utils/db'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'receber')
  if (!nivelCobre(c.nivel, 'caixa')) recusa('Só o caixa ou o gerente devolve ingresso.', 'nivel')
  const codigo = String(getQuery(event).codigo ?? '').replace(/\D/g, '')
  if (codigo && codigo.length !== 6) recusa('O código tem 6 números. Confira no papel.', 'codigo')
  const linhas = await q<any>(
    `SELECT t.id, ${sqlCodigoDeDevolucao('t.id')} AS codigo, t.status, l.name AS lote, tt.name AS tipo,
            COALESCE(t.combo_size, 1)::int AS pessoas, i.unit_total_cents AS valor,
            o.created_at, o.payment_method, p.name AS ponto, s.status = 'aberto' AS caixa_aberto
       FROM tickets t
       JOIN orders o ON o.id = t.order_id
       JOIN order_items i ON i.id = t.order_item_id
       JOIN pos_shifts s ON s.id = o.pos_shift_id
       JOIN pos_terminals p ON p.id = s.terminal_id AND p.location = 'Maquininha'
       JOIN lots l ON l.id = t.lot_id
       LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
      WHERE o.org_id = $1 AND COALESCE(t.combo_seq, 1) = 1
        AND o.created_at >= date_trunc('day', now() AT TIME ZONE 'America/Bahia') AT TIME ZONE 'America/Bahia'
        AND ($2 = '' OR ${sqlCodigoDeDevolucao('t.id')} = $2)
      ORDER BY o.created_at DESC, t.code LIMIT 40`, [c.orgId, codigo])
  return {
    ingressos: linhas.map((t) => ({
      id: t.id, codigo: t.codigo, tipo: t.tipo ?? 'Inteira', lote: t.lote, pessoas: Number(t.pessoas), valorCents: Number(t.valor),
      em: t.created_at, forma: t.payment_method, ponto: t.ponto, devolvido: t.status === 'cancelado', caixaAberto: !!t.caixa_aberto,
    })),
  }
})
