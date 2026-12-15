/**
 * POST /api/comandas/maquininha/cadastro — a maquininha se apresenta (062, sem login).
 *
 * Sem sessão e sem segredo: é a primeira coisa que o app faz. Devolve o segredo (só agora; o
 * banco guarda o hash) e o código de 6 números que a tela mostra grande. A maquininha nasce sem
 * dono e sem função e não faz NADA até o gerente digitar o código no painel.
 *
 * Proteção contra enxurrada (a rota é pública): no máximo 100 cadastros sem dono por hora, e os
 * que ninguém pareou em 7 dias somem.
 */
import { randomBytes, randomInt } from 'node:crypto'
import { hashDoLink, texto } from '../../../utils/comandas'
import { q1 } from '../../../utils/db'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const b = (await readBody<Record<string, any>>(event).catch(() => null)) ?? {}
  const aparelho = String(b.aparelho ?? '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 40)
  if (!aparelho) throw createError({ statusCode: 400, statusMessage: 'Aparelho sem identificação.' })
  const modelo = texto(b.modelo, 80)

  await q1(`DELETE FROM comanda_maquininhas WHERE org_id IS NULL AND criado_em < now() - interval '7 days' RETURNING id`).catch(() => {})
  const recentes = await q1<{ n: number }>(
    `SELECT count(*)::int AS n FROM comanda_maquininhas WHERE org_id IS NULL AND criado_em > now() - interval '1 hour'`)
  if ((recentes?.n ?? 0) >= 100) {
    throw createError({ statusCode: 429, statusMessage: 'Muitas maquininhas novas agora. Espere alguns minutos e abra o app de novo.' })
  }

  const segredo = randomBytes(24).toString('base64url')
  for (let tentativa = 0; tentativa < 8; tentativa++) {
    const codigo = String(randomInt(0, 1_000_000)).padStart(6, '0')
    try {
      await q1(
        `INSERT INTO comanda_maquininhas (aparelho, token_hash, codigo, nome, modelo) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [aparelho, hashDoLink(segredo), codigo, `Maquininha ${codigo}`, modelo])
      return { segredo, codigo }
    } catch (e: any) {
      if (e?.code !== '23505') throw e // código repetido entre as que esperam: sorteia outro
    }
  }
  throw createError({ statusCode: 503, statusMessage: 'Não consegui gerar o código agora. Tente de novo.' })
})
