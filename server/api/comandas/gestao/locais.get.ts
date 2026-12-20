/**
 * GET /api/comandas/gestao/locais — quanto cada local de venda faturou (20/12/2026, dono: "tem
 * que ter métrica de tudo, quanto cada ponto faturou"). Por local: hoje, ontem, 7 dias, este mês
 * e desde sempre, com pedidos, itens, média por pedido, cancelados e o último pedido. Só gerente.
 *
 * Vendido = soma dos itens não cancelados (preço × quantidade − desconto do item), a mesma conta
 * da aba Vendas e do Resumo. Pedido sem local (link antigo, local apagado) vira "Sem local".
 */
import { exigirNivel, intervaloDoDia } from '../../../utils/comandas'
import { q } from '../../../utils/db'

const VENDA = 'i.preco_cents * i.quantidade - i.desconto_cents'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = exigirNivel(event, 'gerente')
  const hoje = intervaloDoDia()
  const ontem = intervaloDoDia(new Date(Date.parse(hoje.inicio) - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' }))
  const seteDias = new Date(Date.parse(hoje.inicio) - 6 * 86_400_000).toISOString()
  const mes = `${hoje.dia.slice(0, 7)}-01T00:00:00-03:00`

  const linhas = await q<any>(
    `SELECT l.ponto_id,
            COALESCE(SUM(${VENDA}) FILTER (WHERE NOT i.cancelado AND l.feito_em >= $2), 0) AS hoje,
            COUNT(DISTINCT l.id) FILTER (WHERE l.feito_em >= $2) AS pedidos_hoje,
            COALESCE(SUM(${VENDA}) FILTER (WHERE NOT i.cancelado AND l.feito_em BETWEEN $3 AND $4), 0) AS ontem,
            COALESCE(SUM(${VENDA}) FILTER (WHERE NOT i.cancelado AND l.feito_em >= $5), 0) AS sete,
            COALESCE(SUM(${VENDA}) FILTER (WHERE NOT i.cancelado AND l.feito_em >= $6), 0) AS mes,
            COALESCE(SUM(${VENDA}) FILTER (WHERE NOT i.cancelado), 0) AS total,
            COUNT(DISTINCT l.id) AS pedidos,
            COALESCE(SUM(i.quantidade) FILTER (WHERE NOT i.cancelado), 0) AS itens,
            COUNT(*) FILTER (WHERE i.cancelado) AS cancelados,
            MAX(l.feito_em) AS ultimo
       FROM comanda_lancamentos l JOIN comanda_lancamento_itens i ON i.lancamento_id = l.id
      WHERE l.org_id = $1
      GROUP BY l.ponto_id`,
    [c.orgId, hoje.inicio, ontem.inicio, ontem.fim, seteDias, mes])

  const n = (v: unknown) => Number(v ?? 0)
  const porPonto: Record<string, any> = {}
  for (const r of linhas) {
    const pedidos = n(r.pedidos)
    porPonto[r.ponto_id ?? 'sem-local'] = {
      hojeCents: n(r.hoje), pedidosHoje: n(r.pedidos_hoje), ontemCents: n(r.ontem), seteDiasCents: n(r.sete),
      mesCents: n(r.mes), totalCents: n(r.total), pedidos, itens: n(r.itens), cancelados: n(r.cancelados),
      mediaPorPedidoCents: pedidos ? Math.round(n(r.total) / pedidos) : 0, ultimoPedido: r.ultimo,
    }
  }
  const soma = (k: string) => Object.values(porPonto).reduce((s: number, p: any) => s + p[k], 0)
  return {
    porPonto,
    total: { hojeCents: soma('hojeCents'), pedidosHoje: soma('pedidosHoje'), ontemCents: soma('ontemCents'),
      seteDiasCents: soma('seteDiasCents'), mesCents: soma('mesCents'), totalCents: soma('totalCents'), pedidos: soma('pedidos') },
  }
})
