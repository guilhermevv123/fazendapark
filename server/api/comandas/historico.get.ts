/**
 * GET /api/comandas/historico?de=AAAA-MM-DD&ate=AAAA-MM-DD (ou ?dias=7) — o que ESTA maquininha fez, dia a dia (15/12/2026).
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
  devolver: 'Devolução', trocar_pulseira: 'Pulseira trocada', pulseira_cadastrada: 'Pulseira cadastrada', anular_pagamento: 'Pagamento anulado', tirar_venda: 'Venda tirada',
  limite: 'Limite alterado', reabrir: 'Conta reaberta', perdoar: 'Conta perdoada', trocar_item: 'Item trocado',
  corrigir_quantidade: 'Quantidade corrigida', desconto_item: 'Desconto no item', desconto_conta: 'Desconto na conta',
  nao_paga: 'Saiu sem pagar', pedido_apos_fechar: 'Pedido depois de fechar', encerrar_dia: 'Dia encerrado', forma_pagamento: 'Forma de pagamento trocada',
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = ctx(event)
  if (!c.aparelho) return { dias: [] }
  /*
   * Período (19/12/2026, pedido do dono: "se eu quiser ver só o de hoje"): `de` e `ate` (AAAA-MM-DD,
   * dias de Vitória da Conquista, até 93 dias). Sem eles vale o antigo `dias` (últimos N dias).
   */
  const qy = getQuery(event)
  const dataOk = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
  let de: string, ate: string
  if (dataOk(qy.de)) {
    de = String(qy.de)
    ate = dataOk(qy.ate) ? String(qy.ate) : de
    if (ate < de) [de, ate] = [ate, de]
    const limite = new Date(Date.parse(ate) - 92 * 86400000).toISOString().slice(0, 10)
    if (de < limite) de = limite
  } else {
    const dias = Math.min(31, Math.max(1, Number(qy.dias) || 7))
    ate = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
    de = new Date(Date.parse(ate) - (dias - 1) * 86400000).toISOString().slice(0, 10)
  }
  const par = [c.orgId, c.aparelho, de, ate]
  const dia = (col: string) => `to_char(${col} AT TIME ZONE 'America/Bahia', 'YYYY-MM-DD')`
  // o dia inteiro em Vitória da Conquista: de 00:00 do `de` até 00:00 do dia seguinte ao `ate`
  const noPeriodo = (col: string) => `${col} >= ($3::date)::timestamp AT TIME ZONE 'America/Bahia'
          AND ${col} < ($4::date + 1)::timestamp AT TIME ZONE 'America/Bahia'`

  const [pedidos, pagamentos, outros] = await Promise.all([
    q<any>(
      `SELECT l.id, l.feito_em AS quando, ${dia('l.feito_em')} AS dia, l.feito_sem_internet, co.numero, co.nome AS cliente,
              po.nome AS ponto,
              COALESCE(json_agg(json_build_object('nome', i.nome, 'qtd', i.quantidade, 'cancelado', i.cancelado,
                         'valor', i.preco_cents * i.quantidade - i.desconto_cents)
                       ORDER BY i.nome) FILTER (WHERE i.id IS NOT NULL), '[]') AS itens,
              COALESCE(sum(i.preco_cents * i.quantidade - i.desconto_cents) FILTER (WHERE NOT i.cancelado), 0)::bigint AS valor,
              bool_and(i.cancelado) AS todo_cancelado
         FROM comanda_lancamentos l
         JOIN comandas co ON co.id = l.comanda_id
         LEFT JOIN comanda_pontos po ON po.id = l.ponto_id
         LEFT JOIN comanda_lancamento_itens i ON i.lancamento_id = l.id
        WHERE l.org_id = $1 AND l.aparelho = $2 AND ${noPeriodo('l.feito_em')}
        GROUP BY l.id, co.numero, co.nome, po.nome
        ORDER BY l.feito_em DESC LIMIT 3000`, par),
    q<any>(
      `SELECT p.feito_em AS quando, ${dia('p.feito_em')} AS dia, p.forma, p.valor_cents AS valor, p.anulado,
              co.numero, co.nome AS cliente
         FROM comanda_pagamentos p JOIN comandas co ON co.id = p.comanda_id
        WHERE p.org_id = $1 AND p.aparelho = $2 AND ${noPeriodo('p.feito_em')}
        ORDER BY p.feito_em DESC LIMIT 3000`, par),
    q<any>(
      `SELECT h.quando, ${dia('h.quando')} AS dia, h.acao, h.descricao, h.quem_nome, co.numero, co.nome AS cliente
         FROM comanda_historico h LEFT JOIN comandas co ON co.id = h.comanda_id
        WHERE h.org_id = $1 AND h.aparelho = $2 AND ${noPeriodo('h.quando')}
          AND h.acao NOT IN ('pagamento', 'pedido') -- o pedido já vem dos lançamentos (sem isto aparecia 2×, como "Registro", 24/12/2026)
        ORDER BY h.quando DESC LIMIT 3000`, par),
  ])

  type Item = { quando: string; tipo: 'pedido' | 'pagamento' | 'conta' | 'outro'; titulo: string; detalhe: string;
    valorCents: number | null; conta: number | null; cliente: string | null; riscado: boolean; semInternet?: boolean
    /** 24/12/2026 (tela mais simples): o local do pedido e a ação do registro, separados do texto */
    ponto?: string | null; acao?: string
    /** só nos pedidos: os itens, pra imprimir a via (19/12/2026) */
    linhas?: { qtd: number; nome: string; valorCents: number }[] }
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
      valorCents: Number(p.valor), conta: p.numero, cliente: p.cliente, ponto: p.ponto ?? null,
      linhas: (p.itens as any[]).filter((i) => !i.cancelado).map((i) => ({ qtd: Number(i.qtd), nome: i.nome, valorCents: Number(i.valor) })),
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
      detalhe: h.descricao, valorCents: null, conta: h.numero, cliente: h.cliente, riscado: false, acao: h.acao })
  }
  return {
    de, ate,
    dias: [...porDia.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([dia, v]) => ({
      dia, resumo: { contas: v.contas, pedidos: v.pedidos, pedidosCents: v.pedidosCents, recebidoCents: v.recebidoCents },
      itens: v.itens.sort((a, b) => new Date(b.quando).getTime() - new Date(a.quando).getTime()),
    })),
  }
})
