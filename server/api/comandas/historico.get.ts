/**
 * GET /api/comandas/historico?dias=7 — o que ESTA maquininha fez, dia a dia (15/12/2026).
 *
 * "Esta maquininha" = o cabeçalho `x-aparelho` que o app manda em toda chamada (fica no
 * aparelho, não na pessoa). O geral de todas fica no painel. Qualquer nível vê.
 *
 * Junta três fontes (antes só vinha o comanda_historico, e os PEDIDOS — que ficam em
 * comanda_lancamentos — não apareciam; o dono achou "bem simples"):
 *   - pedidos lançados aqui (com os itens e o valor; item cancelado não conta no total)
 *   - pagamentos recebidos aqui (anulado aparece riscado e não soma)
 *   - o resto do histórico deste aparelho (conta aberta, pedido desfeito, pulseira trocada…)
 * Cada dia volta com o resumo: contas abertas, pedidos e valor, recebido.
 */
import { ctx } from '../../utils/comandas'
import { q } from '../../utils/db'

const FORMA: Record<string, string> = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito' }
const TITULO: Record<string, string> = {
  abrir: 'Conta aberta', fechar: 'Conta fechada', desfazer_pedido: 'Pedido desfeito', cancelar_item: 'Item cancelado',
  trocar_pulseira: 'Pulseira trocada', pulseira_cadastrada: 'Pulseira cadastrada', anular_pagamento: 'Pagamento anulado',
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = ctx(event)
  if (!c.aparelho) return { dias: [] }
  const dias = Math.min(31, Math.max(1, Number(getQuery(event).dias) || 7))
  const par = [c.orgId, c.aparelho, dias]
  const dia = (col: string) => `to_char(${col} AT TIME ZONE 'America/Bahia', 'YYYY-MM-DD')`

  const [pedidos, pagamentos, outros] = await Promise.all([
    q<any>(
      `SELECT l.id, l.feito_em AS quando, ${dia('l.feito_em')} AS dia, l.feito_sem_internet, co.numero, co.nome AS cliente,
              po.nome AS ponto,
              COALESCE(json_agg(json_build_object('nome', i.nome, 'qtd', i.quantidade, 'cancelado', i.cancelado)
                       ORDER BY i.nome) FILTER (WHERE i.id IS NOT NULL), '[]') AS itens,
              COALESCE(sum(i.preco_cents * i.quantidade - i.desconto_cents) FILTER (WHERE NOT i.cancelado), 0)::bigint AS valor,
              bool_and(i.cancelado) AS todo_cancelado
         FROM comanda_lancamentos l
         JOIN comandas co ON co.id = l.comanda_id
         LEFT JOIN comanda_pontos po ON po.id = l.ponto_id
         LEFT JOIN comanda_lancamento_itens i ON i.lancamento_id = l.id
        WHERE l.org_id = $1 AND l.aparelho = $2 AND l.feito_em >= now() - make_interval(days => $3)
        GROUP BY l.id, co.numero, co.nome, po.nome
        ORDER BY l.feito_em DESC LIMIT 500`, par),
    q<any>(
      `SELECT p.feito_em AS quando, ${dia('p.feito_em')} AS dia, p.forma, p.valor_cents AS valor, p.anulado,
              co.numero, co.nome AS cliente
         FROM comanda_pagamentos p JOIN comandas co ON co.id = p.comanda_id
        WHERE p.org_id = $1 AND p.aparelho = $2 AND p.feito_em >= now() - make_interval(days => $3)
        ORDER BY p.feito_em DESC LIMIT 500`, par),
    q<any>(
      `SELECT h.quando, ${dia('h.quando')} AS dia, h.acao, h.descricao, h.quem_nome, co.numero, co.nome AS cliente
         FROM comanda_historico h LEFT JOIN comandas co ON co.id = h.comanda_id
        WHERE h.org_id = $1 AND h.aparelho = $2 AND h.quando >= now() - make_interval(days => $3)
          AND h.acao <> 'pagamento'
        ORDER BY h.quando DESC LIMIT 500`, par),
  ])

  type Item = { quando: string; tipo: 'pedido' | 'pagamento' | 'conta' | 'outro'; titulo: string; detalhe: string;
    valorCents: number | null; conta: number | null; cliente: string | null; riscado: boolean; semInternet?: boolean }
  const porDia = new Map<string, { itens: Item[]; contas: number; pedidos: number; pedidosCents: number; recebidoCents: number }>()
  const doDia = (d: string) => {
    if (!porDia.has(d)) porDia.set(d, { itens: [], contas: 0, pedidos: 0, pedidosCents: 0, recebidoCents: 0 })
    return porDia.get(d)!
  }
  for (const p of pedidos) {
    const d = doDia(p.dia)
    const riscado = !!p.todo_cancelado
    if (!riscado) { d.pedidos++; d.pedidosCents += Number(p.valor) }
    d.itens.push({
      quando: p.quando, tipo: 'pedido', titulo: 'Pedido', riscado, semInternet: p.feito_sem_internet,
      detalhe: (p.itens as any[]).map((i) => `${i.qtd}× ${i.nome}${i.cancelado ? ' (cancelado)' : ''}`).join(', ') + (p.ponto ? ` · ${p.ponto}` : ''),
      valorCents: Number(p.valor), conta: p.numero, cliente: p.cliente,
    })
  }
  for (const p of pagamentos) {
    const d = doDia(p.dia)
    if (!p.anulado) d.recebidoCents += Number(p.valor)
    d.itens.push({ quando: p.quando, tipo: 'pagamento', titulo: `Recebido · ${FORMA[p.forma] ?? p.forma}`, detalhe: p.anulado ? 'Pagamento anulado' : '',
      valorCents: Number(p.valor), conta: p.numero, cliente: p.cliente, riscado: !!p.anulado })
  }
  for (const h of outros) {
    const d = doDia(h.dia)
    if (h.acao === 'abrir') d.contas++
    d.itens.push({ quando: h.quando, tipo: h.acao === 'abrir' ? 'conta' : 'outro', titulo: TITULO[h.acao] ?? 'Registro',
      detalhe: h.descricao, valorCents: null, conta: h.numero, cliente: h.cliente, riscado: false })
  }
  return {
    dias: [...porDia.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([dia, v]) => ({
      dia, resumo: { contas: v.contas, pedidos: v.pedidos, pedidosCents: v.pedidosCents, recebidoCents: v.recebidoCents },
      itens: v.itens.sort((a, b) => new Date(b.quando).getTime() - new Date(a.quando).getTime()),
    })),
  }
})
