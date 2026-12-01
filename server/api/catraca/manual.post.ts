/**
 * POST /api/catraca/manual — o gerente libera o giro na mão pela ponte (internet fora,
 * pulseira com defeito, criança no colo). Fica no livro com `manual = true` e o motivo.
 *
 * `{ leituraId, sentido, eventId, motivo, uid?, portao?, deviceId?, offline?, lidaEm? }`
 */
import { z } from 'zod'
import { q, q1 } from '../../utils/db'
import { uidLimpo } from '../../utils/comandas'
import { gravarNoLivro, leituraIdValido, lidaEmAceitavel, resposta, respostaJaDada, type Consulta } from '../../utils/catraca-pulseira'

const Entrada = z.object({
  leituraId: z.string().min(8).max(80),
  sentido: z.enum(['entrada', 'saida']),
  eventId: z.string().uuid(),
  motivo: z.string().trim().min(3).max(200),
  uid: z.string().max(40).optional(),
  portao: z.string().max(40).optional(),
  deviceId: z.string().max(60).optional(),
  offline: z.boolean().optional(),
  lidaEm: z.string().max(40).optional(),
})

export default defineEventHandler(async (event) => {
  const p = Entrada.safeParse(await readBody(event).catch(() => null))
  if (!p.success) throw createError({ statusCode: 400, statusMessage: 'Escreva o motivo da liberação (mínimo 3 letras).' })
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const leituraId = leituraIdValido(p.data.leituraId)
  if (!leituraId) throw createError({ statusCode: 400, statusMessage: 'Id da leitura inválido' })
  const ev = await q1(`SELECT id FROM events WHERE id = $1 AND org_id = $2`, [p.data.eventId, orgId])
  if (!ev) throw createError({ statusCode: 404, statusMessage: 'Evento não encontrado' })
  const run: Consulta = (sql, params) => q(sql, params)
  const ja = await respostaJaDada(run, orgId, leituraId)
  if (ja) return ja
  const { sentido, motivo } = p.data
  const r = resposta(sentido === 'entrada' ? 'liberar_entrada' : 'liberar_saida', 'manual',
    `Liberado na mão: ${motivo}`, 'LIBERADO', 'PELO GERENTE')
  await gravarNoLivro(run, {
    orgId, eventId: p.data.eventId, leituraId, uid: uidLimpo(p.data.uid) ?? 'manual', pulseiraId: null, comandaId: null,
    sentido, r, portao: p.data.portao, deviceId: p.data.deviceId, offline: !!p.data.offline, manual: true,
    lidaEm: p.data.offline ? lidaEmAceitavel(p.data.lidaEm) : null,
  })
  return r
})
