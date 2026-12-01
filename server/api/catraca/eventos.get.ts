/**
 * GET /api/catraca/eventos — os eventos que a ponte da catraca pode atender.
 *
 * A ponte da portaria entra com um login de papel `portaria`, que de propósito NÃO abre
 * `/api/admin/eventos` (lá vai nome, local e, para quem pode, dinheiro). Aqui só sai o mínimo
 * para escolher o evento do dia: id, nome e horário. Cancelado e excluído ficam de fora, e a
 * janela é de ontem até os próximos 60 dias — evento velho na lista só serve para errar.
 * O recorte por organização vem da sessão, nunca de parâmetro.
 */
import { q } from '../../utils/db'

export default defineEventHandler(async (event) => {
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const linhas = await q<{ id: string; nome: string; status: string; inicio: string | null; fim: string | null }>(
    `SELECT e.id, e.name AS nome, e.status, e.starts_at AS inicio, e.ends_at AS fim
       FROM events e
      WHERE e.org_id = $1
        AND e.excluido_em IS NULL
        AND e.status <> 'cancelado'
        AND (e.starts_at IS NULL OR COALESCE(e.ends_at, e.starts_at) >= now() - interval '1 day')
        AND (e.starts_at IS NULL OR e.starts_at <= now() + interval '60 days')
      ORDER BY e.starts_at NULLS LAST`, [orgId])
  return linhas
})
