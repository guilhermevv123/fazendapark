/** GET /api/comandas/pix/:id — o cliente já pagou? Pago, a venda já volta registrada. */
import { ctx, exigirFuncao, resumoDaComanda } from '../../../../utils/comandas'
import { acharPix, conferirPixUmaVez, funcaoDoPix, vendaDoPix } from '../../../../utils/pix-maquininha'

export default defineEventHandler(async (event) => {
  const c = ctx(event)
  const linha = await acharPix(c.orgId, getRouterParam(event, 'id') ?? '')
  exigirFuncao(event, funcaoDoPix(linha))
  // Asaas ou banco falhou agora: a tela continua esperando e pergunta de novo em 3 s
  const l = await conferirPixUmaVez(linha).catch((e: any) => {
    console.warn('[pix maquininha] não consegui perguntar agora:', e?.message ?? e)
    return linha
  })
  return { situacao: l.situacao, erro: l.erro, conta: l.comanda_id ? await resumoDaComanda(c.orgId, l.comanda_id) : null, venda: await vendaDoPix(l) }
})
