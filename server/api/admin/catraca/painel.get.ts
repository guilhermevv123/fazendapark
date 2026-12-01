/**
 * GET /api/admin/catraca/painel — a portaria vista de longe (só o dono: rota sem área em
 * `papeis.ts` é do master).
 *
 * Devolve cada computador de portaria (ponte) com o último estado que ele mandou e há quanto
 * tempo, e as linhas do diário, das mais novas para as mais velhas.
 * Filtros: `?nivel=erro|aviso` (aviso traz aviso+erro), `?device=`, `?busca=` (texto),
 * `?antes=<iso>` para paginar, `?limite=` (até 500).
 */
import { q } from '../../../utils/db'

export default defineEventHandler(async (event) => {
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const qs = getQuery(event)
  const nivel = qs.nivel === 'erro' ? ['erro'] : qs.nivel === 'aviso' ? ['aviso', 'erro'] : ['info', 'aviso', 'erro']
  const device = typeof qs.device === 'string' && qs.device ? qs.device.slice(0, 80) : null
  const busca = typeof qs.busca === 'string' && qs.busca.trim() ? `%${qs.busca.trim().slice(0, 80)}%` : null
  const antes = typeof qs.antes === 'string' && Number.isFinite(Date.parse(qs.antes)) ? qs.antes : null
  const limite = Math.min(Math.max(Number(qs.limite) || 200, 1), 500)

  const aparelhos = await q(
    `SELECT device_id AS "deviceId", versao, estado, ultimo_contato AS "ultimoContato",
            EXTRACT(EPOCH FROM now() - ultimo_contato)::int AS "segundosSemContato"
       FROM catraca_aparelhos WHERE org_id = $1
      ORDER BY ultimo_contato DESC`, [orgId])

  const linhas = await q(
    `SELECT id, device_id AS "deviceId", nivel, tipo, catraca, mensagem, dados,
            ocorrido_em AS "em", recebido_em AS "recebidoEm"
       FROM catraca_log
      WHERE org_id = $1 AND nivel = ANY($2)
        AND ($3::text IS NULL OR device_id = $3)
        AND ($4::text IS NULL OR mensagem ILIKE $4 OR tipo ILIKE $4 OR catraca ILIKE $4 OR dados::text ILIKE $4)
        AND ($5::timestamptz IS NULL OR ocorrido_em < $5)
      ORDER BY ocorrido_em DESC
      LIMIT $6`, [orgId, nivel, device, busca, antes, limite])

  const resumo = await q(
    `SELECT nivel, count(*)::int AS total FROM catraca_log
      WHERE org_id = $1 AND ocorrido_em > now() - interval '24 hours'
      GROUP BY nivel`, [orgId])

  return { aparelhos, linhas, resumo24h: Object.fromEntries(resumo.map((r: any) => [r.nivel, r.total])) }
})
