/**
 * GET /api/comandas/gestao/maquininhas — as maquininhas desta organização (062), pro gerente
 * ver, mudar a função e desligar. As que ainda esperam pareamento não aparecem: elas não são de
 * ninguém até o gerente digitar o código delas.
 */
import { exigirNivel, presencaDaMaquininha } from '../../../utils/comandas'
import { q } from '../../../utils/db'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = exigirNivel(event, 'gerente')
  const linhas = await q<any>(
    `SELECT m.id, m.nome, m.aparelho, m.modelo, m.nivel, m.liberada_em, m.desativada_em, m.ultimo_uso_em,
            u.name AS liberada_por_nome,
            -- local do último pedido desta maquininha (quando o servidor ainda não ouviu ela)
            (SELECT l.ponto_id FROM comanda_lancamentos l
              WHERE l.org_id = m.org_id AND l.aparelho = m.aparelho AND l.ponto_id IS NOT NULL
              ORDER BY l.recebido_em DESC LIMIT 1) AS ultimo_ponto_id
       FROM comanda_maquininhas m LEFT JOIN users u ON u.id = m.liberada_por
      WHERE m.org_id = $1
      ORDER BY (m.desativada_em IS NULL) DESC, m.nome`, [c.orgId])
  const pontos = new Map((await q<any>(`SELECT id, nome, ativo FROM comanda_pontos WHERE org_id = $1`, [c.orgId])).map((p) => [p.id, p]))
  return {
    maquininhas: linhas.map((m) => {
      const pr = presencaDaMaquininha(m.id)
      const pontoId = pr?.pontoId || m.ultimo_ponto_id || ''
      const ponto = pontos.get(pontoId)
      return {
      id: m.id,
      nome: m.nome,
      aparelho: m.aparelho,
      modelo: m.modelo,
      nivel: m.nivel,
      ativa: !m.desativada_em,
      liberadaEm: m.liberada_em,
      liberadaPor: m.liberada_por_nome,
      ultimoUso: pr ? new Date(pr.em).toISOString() : m.ultimo_uso_em,
      // ligada agora = falou com o servidor nos últimos 2 min (o app chama ao menos a cada minuto)
      online: !!pr && Date.now() - pr.em < 120_000,
      local: ponto ? ponto.nome : null,
      localAtivo: ponto ? !!ponto.ativo : null,
      versaoTelas: pr?.telas || null,
      versaoApk: pr?.apk || null,
      }
    }),
  }
})
