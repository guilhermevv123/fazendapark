/**
 * GET /api/comandas/gestao/maquininhas — as maquininhas desta organização (062), pro gerente
 * ver, mudar a função e desligar. As que ainda esperam pareamento não aparecem: elas não são de
 * ninguém até o gerente digitar o código delas.
 */
import { exigirNivel } from '../../../utils/comandas'
import { q } from '../../../utils/db'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = exigirNivel(event, 'gerente')
  const linhas = await q<any>(
    `SELECT m.id, m.nome, m.aparelho, m.modelo, m.nivel, m.liberada_em, m.desativada_em, m.ultimo_uso_em,
            u.name AS liberada_por_nome
       FROM comanda_maquininhas m LEFT JOIN users u ON u.id = m.liberada_por
      WHERE m.org_id = $1
      ORDER BY (m.desativada_em IS NULL) DESC, m.nome`, [c.orgId])
  return {
    maquininhas: linhas.map((m) => ({
      id: m.id,
      nome: m.nome,
      aparelho: m.aparelho,
      modelo: m.modelo,
      nivel: m.nivel,
      ativa: !m.desativada_em,
      liberadaEm: m.liberada_em,
      liberadaPor: m.liberada_por_nome,
      ultimoUso: m.ultimo_uso_em,
    })),
  }
})
