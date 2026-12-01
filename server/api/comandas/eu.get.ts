/**
 * GET /api/comandas/eu — o nível de quem está logado nas comandas, sem 403.
 *
 * Quem responde é o porteiro (`middleware/04.comandas.ts`), que já leu a sessão e o
 * `comanda_acessos`. `nivel: null` = não entra nas comandas (sem nível, ou desligadas e não é o dono).
 * O painel usa pra: mandar o funcionário "só comandas" direto pra Gestão depois do login e
 * mostrar a cada nível só as abas que o servidor libera. Esconder aba é conforto; quem tranca
 * continua sendo o `exigirNivel` de cada rota.
 */
export default defineEventHandler((event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const eu = (event.context as any).comandaEu as { nivel: string | null; master: boolean; soComandas: boolean; ligadas: boolean } | undefined
  return eu ?? { nivel: null, master: false, soComandas: false, ligadas: false }
})
