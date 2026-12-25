/**
 * GET /api/comandas/gestao/contas?situacao=&q=&dia= — todas as contas, com busca.
 *
 * `q` acha por nome, responsável, telefone, número da conta ou número da pulseira (qualquer
 * pulseira que a conta já teve). `dia` vazio = todos os dias. `situacao=devendo` junta
 * "não paga" e "cobrada".
 */
import { exigirNivel, intervaloDoDia, resumoDaLinha, SQL_RESUMO } from '../../../utils/comandas'
import { q } from '../../../utils/db'

/** venda avulsa: paga na hora, sem cartão nenhum ligado a ela */
const AVULSA = `(c.origem = 'atendimento' AND c.situacao IN ('paga','paga_depois')
  AND NOT EXISTS (SELECT 1 FROM comanda_vinculos v WHERE v.comanda_id = c.id))`

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = exigirNivel(event, 'caixa')
  const SEM_ACENTO = (col: string) => `translate(lower(${col}), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')`
  const { situacao, q: busca, dia } = getQuery(event) as Record<string, string | undefined>
  const onde: string[] = ['c.org_id = $1']
  const par: any[] = [c.orgId]
  // 25/12/2026 (dono): filtros de um toque. Venda tirada (todos os itens cancelados) só aparece em
  // "Todas" e em "Canceladas"
  const TEM_VALIDO = `EXISTS (SELECT 1 FROM comanda_lancamento_itens x WHERE x.comanda_id = c.id AND NOT x.cancelado)`
  const TIRADA = `(c.situacao = 'paga' AND EXISTS (SELECT 1 FROM comanda_lancamento_itens x WHERE x.comanda_id = c.id) AND NOT ${TEM_VALIDO})`
  if (situacao === 'devendo') onde.push(`c.situacao IN ('nao_paga','cobrada')`)
  else if (situacao === 'pagas') onde.push(`c.situacao IN ('paga','paga_depois') AND NOT ${TIRADA}`)
  else if (situacao === 'avulsas') onde.push(`${AVULSA} AND NOT ${TIRADA}`)
  else if (situacao === 'canceladas') onde.push(TIRADA)
  else if (situacao) { par.push(situacao); onde.push(`c.situacao = $${par.length}`) }
  if (dia) {
    const d = intervaloDoDia(dia)
    par.push(d.inicio, d.fim)
    onde.push(`c.aberta_em BETWEEN $${par.length - 1} AND $${par.length}`)
  }
  const t = String(busca ?? '').trim()
  if (t) {
    par.push(`%${t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()}%`, t.replace(/\D/g, '') || '__nada__')
    const a = par.length - 1
    const b = par.length
    // sem acento dos dois lados: "joao" acha "João" (20/12/2026)
    onde.push(`(${SEM_ACENTO('c.nome')} LIKE $${a} OR ${SEM_ACENTO('c.responsavel_nome')} LIKE $${a}
               OR c.responsavel_telefone LIKE '%' || $${b} || '%' OR c.numero::text = $${b}
               OR EXISTS (SELECT 1 FROM comanda_vinculos v JOIN comanda_pulseiras pu ON pu.id = v.pulseira_id
                           WHERE v.comanda_id = c.id AND (pu.uid = $${b} OR lower(pu.uid) LIKE $${a})))`)
  }
  // na venda avulsa a linha diz o que foi vendido e como pagou (é assim que se reconhece o teste)
  const linhas = await q<any>(
    `SELECT r.*, a.avulsa,
            CASE WHEN a.avulsa THEN (SELECT string_agg(i.quantidade || '× ' || i.nome, ', ' ORDER BY i.id) FROM comanda_lancamento_itens i WHERE i.comanda_id = r.id AND (r.tirada OR NOT i.cancelado)) END AS vendido,
            CASE WHEN a.avulsa THEN (SELECT string_agg(DISTINCT p.forma, ' + ') FROM comanda_pagamentos p WHERE p.comanda_id = r.id) END AS formas
       FROM (${SQL_RESUMO} WHERE ${onde.join(' AND ')} ORDER BY c.aberta_em DESC LIMIT 300) r
       CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM comandas c WHERE c.id = r.id AND ${AVULSA}) AS avulsa) a
      ORDER BY r.aberta_em DESC`, par)
  return {
    contas: linhas.map((r) => ({ ...resumoDaLinha(r), avulsa: !!r.avulsa, vendido: r.vendido ?? null, formas: r.formas ?? null })),
    podeTirar: c.nivel === 'gerente',
  }
})
