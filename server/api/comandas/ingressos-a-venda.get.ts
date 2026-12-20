/**
 * GET /api/comandas/ingressos-a-venda — Abrir conta → Comprar ingresso, na maquininha (20/12/2026).
 *
 * O que a maquininha pode vender agora: os eventos ativos da organização (de ontem até 60 dias,
 * a mesma janela da catraca) e, do escolhido (`?evento=`, ou o primeiro), o catálogo do BALCÃO —
 * as mesmas travas da venda no guichê do painel (`catalogoDoBalcao`).
 *
 * Preço: o do SITE + o acréscimo presencial (`comanda_config`, R$ 10 de padrão; dono: "de maneira
 * presencial é R$ 10 mais caro"). `siteCents` vai junto pra a tela mostrar a diferença.
 * Só a maquininha marcada no painel vende (`vendeIngresso`, 065).
 */
import { q } from '../../utils/db'
import { configDaComanda, exigirFuncao, recusa } from '../../utils/comandas'
import { totalNoSite, totalPresencial } from '../../utils/preco-presencial'
import type { ModoTaxa } from '../../utils/dinheiro'
import { MOTIVOS } from '../../utils/meia-entrada'
import { catalogoDoBalcao } from '../admin/evento/[id]/pdv/catalogo.get'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  if (!c.vendeIngresso) recusa('Esta maquininha não vende ingresso. O gerente libera no painel, em Maquininhas.', 'nao_vende_ingresso')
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
  const { acrescimoPresencialCents: acrescimo } = await configDaComanda(c.orgId)
  // o preço do site precisa da face crua do lote e do desconto/preço próprio de cada tipo
  const ev = (await q<any>(`SELECT fee_bps, fee_mode_online FROM events WHERE id = $1`, [escolhido.id]))[0]
  const feeBps = Number(ev?.fee_bps ?? 0)
  const modoSite = (ev?.fee_mode_online ?? 'repassar') as ModoTaxa
  const tiposCrus = new Map((await q<any>(
    `SELECT id, discount_bps, price_cents FROM ticket_types WHERE id = ANY($1::uuid[])`,
    [cat.lotes.flatMap((l: any) => l.tipos.map((t: any) => t.id))])).map((t) => [t.id, t]))
  const lotes = cat.lotes.map((l: any) => ({
    ...l,
    siteCents: totalNoSite(l.faceCents, null, feeBps, modoSite),
    balcaoCents: totalPresencial(l.faceCents, null, feeBps, modoSite, acrescimo),
    tipos: l.tipos.map((t: any) => {
      const cru = tiposCrus.get(t.id)
      const tipo = { descontoBps: Number(cru?.discount_bps ?? 0), precoProprioCents: cru?.price_cents == null ? null : Number(cru.price_cents) }
      return {
        ...t,
        siteCents: totalNoSite(l.faceCents, tipo, feeBps, modoSite),
        balcaoCents: totalPresencial(l.faceCents, tipo, feeBps, modoSite, acrescimo),
      }
    }),
  }))
  return {
    eventos: eventos.map((e) => ({ id: e.id, nome: e.nome })),
    evento: { id: escolhido.id, nome: escolhido.nome },
    lotes,
    acrescimoCents: acrescimo,
    motivos,
  }
})
