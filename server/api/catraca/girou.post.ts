/**
 * POST /api/catraca/girou — a ponte avisa se a pessoa passou depois da liberação.
 *
 * `{ leituraId, girou }`. A Fit 4 conta o giro do braço; se a catraca liberou e ninguém
 * girou no tempo dela, a ponte manda `girou: false` e a passagem não vale:
 *   - na entrada, a mesma pulseira pode tentar de novo (ver `entradaAnteriorFoiDesistencia`);
 *   - na saída, a baixa continua valendo pra sair.
 * Só muda a linha uma vez (de null pra true/false).
 */
import { z } from 'zod'
import { q1 } from '../../utils/db'
import { leituraIdValido } from '../../utils/catraca-pulseira'

const Entrada = z.object({ leituraId: z.string().min(8).max(80), girou: z.boolean() })

export default defineEventHandler(async (event) => {
  const p = Entrada.safeParse(await readBody(event).catch(() => null))
  if (!p.success) throw createError({ statusCode: 400, statusMessage: 'Aviso de giro inválido' })
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const leituraId = leituraIdValido(p.data.leituraId)
  if (!leituraId) throw createError({ statusCode: 400, statusMessage: 'Id da leitura inválido' })
  const r = await q1<{ girou: boolean | null }>(
    `UPDATE catraca_passagens SET girou = COALESCE(girou, $3)
      WHERE org_id = $1 AND leitura_id = $2 AND acao <> 'negar'
      RETURNING girou`, [orgId, leituraId, p.data.girou])
  if (!r) throw createError({ statusCode: 404, statusMessage: 'Leitura não encontrada' })
  return { ok: true, girou: r.girou }
})
