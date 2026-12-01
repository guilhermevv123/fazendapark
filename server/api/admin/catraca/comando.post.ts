/**
 * POST /api/admin/catraca/comando — o dono pede uma ação para a ponte do portão, de longe.
 *
 * `{ deviceId, comando }`, comando = reconectar | baixar_lista | enviar_log_completo.
 * A ponte recebe na próxima vez que mandar o diário (a cada poucos segundos). Pedido com
 * mais de 1 hora sem ser entregue é ignorado (a ponte estava desligada).
 */
import { z } from 'zod'
import { q1 } from '../../../utils/db'

const Entrada = z.object({
  deviceId: z.string().min(1).max(80),
  comando: z.enum(['reconectar', 'baixar_lista', 'enviar_log_completo']),
})

export default defineEventHandler(async (event) => {
  const p = Entrada.safeParse(await readBody(event).catch(() => null))
  if (!p.success) throw createError({ statusCode: 400, statusMessage: 'Pedido inválido' })
  const s = (event.context as any).sessao
  if (!s?.orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const existe = await q1(`SELECT 1 FROM catraca_aparelhos WHERE org_id = $1 AND device_id = $2`, [s.orgId, p.data.deviceId])
  if (!existe) throw createError({ statusCode: 404, statusMessage: 'Computador da portaria não encontrado' })
  const r = await q1<{ id: string }>(
    `INSERT INTO catraca_comandos (org_id, device_id, comando, pedido_por) VALUES ($1, $2, $3, $4) RETURNING id`,
    [s.orgId, p.data.deviceId, p.data.comando, s.usuarioId ?? null])
  return { ok: true, id: r?.id }
})
