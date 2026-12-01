/**
 * POST /api/catraca/log — a ponte do portão manda o estado dela e as linhas novas do diário.
 *
 * Serve para acompanhar a portaria de longe (tela `/admin/catraca`) e devolve os pedidos que
 * o dono fez no painel para esta ponte (reconectar, baixar a lista, mandar o log completo).
 * Reenviar o mesmo lote não duplica (`linhaId` nasce na ponte). O diário não decide nada:
 * se esta rota falhar, a catraca continua funcionando e a ponte guarda as linhas para depois.
 */
import { z } from 'zod'
import { q, tx } from '../../utils/db'

const Linha = z.object({
  id: z.string().regex(/^[0-9A-Za-z_-]{8,80}$/),
  nivel: z.enum(['info', 'aviso', 'erro']),
  tipo: z.string().min(1).max(40),
  catraca: z.string().max(60).nullish(),
  mensagem: z.string().min(1).max(2000),
  dados: z.record(z.any()).nullish(),
  em: z.string().datetime({ offset: true }),
})
const Entrada = z.object({
  deviceId: z.string().min(1).max(80),
  versao: z.string().max(40).nullish(),
  estado: z.record(z.any()).default({}),
  linhas: z.array(Linha).max(500).default([]),
})

/** Hora que veio da ponte, mas sem aceitar relógio doido (até 1 dia à frente, 30 dias atrás). */
function horaAceitavel(iso: string) {
  const t = Date.parse(iso)
  const agora = Date.now()
  if (!Number.isFinite(t) || t > agora + 86_400_000 || t < agora - 30 * 86_400_000) return new Date(agora).toISOString()
  return new Date(t).toISOString()
}

export default defineEventHandler(async (event) => {
  const p = Entrada.safeParse(await readBody(event).catch(() => null))
  if (!p.success) throw createError({ statusCode: 400, statusMessage: 'Diário da catraca inválido' })
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const { deviceId, versao, estado, linhas } = p.data
  const estadoJson = JSON.stringify(estado)
  if (estadoJson.length > 50_000) throw createError({ statusCode: 413, statusMessage: 'Estado grande demais' })

  return await tx(async (c) => {
    await c.query(
      `INSERT INTO catraca_aparelhos (org_id, device_id, versao, estado, ultimo_contato)
       VALUES ($1, $2, $3, $4::jsonb, now())
       ON CONFLICT (org_id, device_id)
       DO UPDATE SET versao = EXCLUDED.versao, estado = EXCLUDED.estado, ultimo_contato = now()`,
      [orgId, deviceId, versao ?? null, estadoJson])

    if (linhas.length) {
      await c.query(
        `INSERT INTO catraca_log (org_id, device_id, linha_id, nivel, tipo, catraca, mensagem, dados, ocorrido_em)
         SELECT $1, $2, l->>'id', l->>'nivel', l->>'tipo', l->>'catraca', l->>'mensagem', l->'dados', (l->>'em')::timestamptz
           FROM jsonb_array_elements($3::jsonb) l
         ON CONFLICT (org_id, linha_id) DO NOTHING`,
        [orgId, deviceId, JSON.stringify(linhas.map((l) => ({ ...l, em: horaAceitavel(l.em), dados: l.dados ?? null })))])
    }

    const comandos = await c.query<{ id: string; comando: string }>(
      `UPDATE catraca_comandos SET entregue_em = now()
        WHERE org_id = $1 AND device_id = $2 AND entregue_em IS NULL
          AND pedido_em > now() - interval '1 hour'
        RETURNING id, comando`, [orgId, deviceId])
    return { ok: true, recebidas: linhas.length, comandos: comandos.rows.map((r) => r.comando) }
  }).finally(() => {
    // Diário velho não serve para nada: de vez em quando apaga o que passou de 90 dias.
    if (Math.random() < 0.005) {
      q(`DELETE FROM catraca_log WHERE org_id = $1 AND ocorrido_em < now() - interval '90 days'`, [orgId])
        .catch((e) => console.error('[catraca/log] limpeza falhou:', e.message))
    }
  })
})
