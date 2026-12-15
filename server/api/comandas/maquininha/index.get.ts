/**
 * GET /api/comandas/maquininha — "já fui liberada?" (062). Só pela maquininha, com o segredo
 * (o porteiro `04.comandas.ts` deixa a linha em `event.context.maquininha`).
 *
 * Aguardando → `{ liberada: false, codigo }` (a tela mostra o código grande e pergunta de novo
 * de tempos em tempos). Liberada → `{ liberada: true, nome, nivel }`.
 */
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const m = (event.context as any).maquininha
  if (!m) throw createError({ statusCode: 400, statusMessage: 'Só a maquininha pergunta isto.' })
  if (!m.nivel) return { liberada: false, codigo: m.codigo }
  return { liberada: true, nome: m.nome, nivel: m.nivel }
})
