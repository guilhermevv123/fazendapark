/**
 * GET /api/comandas/gestao/pagantes — QUEM JÁ PAGOU num período, uma linha por conta (25/12/2026, dono:
 * "ver o nome de quem já pagou, ficar salvo"). Conta o que foi recebido no período; pagamento anulado
 * (venda de teste tirada) não entra.
 *
 * Filtros: de, ate (padrão hoje), forma (pix | debito | credito | dinheiro), q (nome, nº da conta, telefone).
 */
import { exigirNivel, intervaloDoDia } from '../../../utils/comandas'
import { q } from '../../../utils/db'

const LIMITE = 2000
const FORMAS = ['pix', 'debito', 'credito', 'dinheiro']

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const c = exigirNivel(event, 'gerente')
  const qy = getQuery(event)
  const de = intervaloDoDia(qy.de)
  let ate = intervaloDoDia(qy.ate ?? de.dia)
  if (ate.dia < de.dia) ate = de

  const par: unknown[] = [c.orgId, de.inicio, ate.fim]
  const filtros: string[] = []
  // quem pagou metade no Pix e metade no débito aparece nos dois filtros, com o valor daquela forma
  if (FORMAS.includes(String(qy.forma))) { par.push(qy.forma); filtros.push(`p.forma = $${par.length}`) }
  const busca = typeof qy.q === 'string' ? qy.q.trim().slice(0, 60) : ''
  if (busca) {
    const SEM_ACENTO = (col: string) => `translate(lower(${col}), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')`
    par.push(`%${busca.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()}%`, busca.replace(/\D/g, '') || '__nada__')
    const a = `$${par.length - 1}`
    const b = `$${par.length}`
    filtros.push(`(${SEM_ACENTO('c.nome')} LIKE ${a} OR ${SEM_ACENTO('c.responsavel_nome')} LIKE ${a} OR c.numero::text = ${b} OR c.responsavel_telefone LIKE '%' || ${b} || '%')`)
  }

  const linhas = await q<any>(
    `SELECT c.id, c.numero, c.nome, c.responsavel_nome, c.responsavel_telefone, c.situacao, c.desconto_cents,
            max(p.feito_em) AS pago_em, sum(p.valor_cents)::bigint AS pago,
            json_agg(json_build_object('forma', p.forma, 'valorCents', p.valor_cents) ORDER BY p.feito_em) AS pagamentos,
            string_agg(DISTINCT COALESCE(k.nome, 'Maquininha ' || m.nome, u.name), ', ') AS recebeu
       FROM comanda_pagamentos p
       JOIN comandas c ON c.id = p.comanda_id
       LEFT JOIN comanda_links k ON k.id = p.link_id
       LEFT JOIN LATERAL (SELECT x.nome FROM comanda_maquininhas x WHERE x.org_id = p.org_id AND x.aparelho = p.aparelho LIMIT 1) m ON true
       LEFT JOIN users u ON u.id = p.feito_por
      WHERE p.org_id = $1 AND NOT p.anulado AND p.feito_em BETWEEN $2 AND $3 ${filtros.map((f) => `AND ${f}`).join(' ')}
      GROUP BY c.id
      ORDER BY max(p.feito_em) DESC
      LIMIT ${LIMITE}`, par)

  const porForma: Record<string, number> = { pix: 0, debito: 0, credito: 0, dinheiro: 0 }
  const pagantes = linhas.map((r) => {
    // duas parcelas na mesma forma viram uma só ("Pix R$ 40,00")
    const formas: Record<string, number> = {}
    for (const p of r.pagamentos as { forma: string; valorCents: number }[]) {
      formas[p.forma] = (formas[p.forma] ?? 0) + Number(p.valorCents)
      porForma[p.forma] = (porForma[p.forma] ?? 0) + Number(p.valorCents)
    }
    return {
      id: r.id, numero: Number(r.numero), nome: r.nome, responsavelNome: r.responsavel_nome, telefone: r.responsavel_telefone,
      situacao: r.situacao, descontoCents: Number(r.desconto_cents), pagoEm: r.pago_em, pagoCents: Number(r.pago),
      formas: Object.entries(formas).map(([forma, valorCents]) => ({ forma, valorCents })), recebeu: r.recebeu,
    }
  })
  return { de: de.dia, ate: ate.dia, pagantes, porForma, totalCents: pagantes.reduce((s, p) => s + p.pagoCents, 0), limite: LIMITE }
})
