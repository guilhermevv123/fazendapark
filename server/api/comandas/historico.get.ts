/**
 * GET /api/comandas/historico?dias=7 — o que ESTA maquininha fez (15/12/2026, pedido do dono):
 * contas abertas, pedidos lançados, pagamentos recebidos, desfeitos… dia a dia.
 *
 * "Esta maquininha" = o cabeçalho `x-aparelho` que o app manda em toda chamada (fica no
 * aparelho, não na pessoa). Sem ele não há histórico. O geral de todas fica no painel.
 * Qualquer nível vê (é o que ele mesmo fez naquele aparelho).
 */
import { ctx } from '../../utils/comandas'
import { q } from '../../utils/db'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = ctx(event)
  if (!c.aparelho) return { dias: [] }
  const dias = Math.min(31, Math.max(1, Number(getQuery(event).dias) || 7))
  const linhas = await q<any>(
    `SELECT h.quando, h.quem_nome, h.acao, h.descricao, co.numero, co.nome AS cliente,
            to_char(h.quando AT TIME ZONE 'America/Bahia', 'YYYY-MM-DD') AS dia
       FROM comanda_historico h
       LEFT JOIN comandas co ON co.id = h.comanda_id
      WHERE h.org_id = $1 AND h.aparelho = $2
        AND h.quando >= now() - make_interval(days => $3)
      ORDER BY h.quando DESC
      LIMIT 500`, [c.orgId, c.aparelho, dias])
  const porDia = new Map<string, any[]>()
  for (const l of linhas) {
    if (!porDia.has(l.dia)) porDia.set(l.dia, [])
    porDia.get(l.dia)!.push({ quando: l.quando, quem: l.quem_nome, acao: l.acao, descricao: l.descricao, conta: l.numero, cliente: l.cliente })
  }
  return { dias: [...porDia.entries()].map(([dia, itens]) => ({ dia, itens })) }
})
