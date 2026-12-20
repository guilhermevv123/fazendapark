/**
 * GET /api/comandas/ingressos-a-venda — Abrir conta → Comprar ingresso, na maquininha (20/12/2026).
 *
 * O que a maquininha pode vender agora: os eventos ativos da organização (de ontem até 60 dias,
 * a mesma janela da catraca) e, do escolhido (`?evento=`, ou o primeiro), o catálogo do BALCÃO —
 * o mesmo preço e as mesmas travas da venda no guichê do painel (`catalogoDoBalcao`).
 */
import { q } from '../../utils/db'
import { exigirFuncao } from '../../utils/comandas'
import { MOTIVOS } from '../../utils/meia-entrada'
import { catalogoDoBalcao } from '../admin/evento/[id]/pdv/catalogo.get'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  const eventos = await q<{ id: string; nome: string; inicio: string | null }>(
    `SELECT e.id, e.name AS nome, e.starts_at AS inicio
       FROM events e
      WHERE e.org_id = $1
        AND e.excluido_em IS NULL
        AND e.status = 'ativo'
        AND (e.starts_at IS NULL OR COALESCE(e.ends_at, e.starts_at) >= now() - interval '1 day')
        AND (e.starts_at IS NULL OR e.starts_at <= now() + interval '60 days')
      ORDER BY e.starts_at NULLS LAST`, [c.orgId])
  const motivos = Object.entries(MOTIVOS).map(([id, m]) => ({ id, nome: m.rotulo }))
  if (!eventos.length) return { eventos: [], evento: null, lotes: [], motivos }

  const pedido = String(getQuery(event).evento ?? '')
  const escolhido = eventos.find((e) => e.id === pedido) ?? eventos[0]!
  const cat = await catalogoDoBalcao(escolhido.id)
  return {
    eventos: eventos.map((e) => ({ id: e.id, nome: e.nome })),
    evento: { id: escolhido.id, nome: escolhido.nome },
    lotes: cat.lotes,
    motivos,
  }
})
