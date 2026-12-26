/** POST /api/comandas/pix/:id/cancelar — apaga o QR. Se o cliente pagou no último instante, volta 'pago' com a venda. */
import { ctx, exigirFuncao, resumoDaComanda } from '../../../../utils/comandas'
import { acharPix, cancelarPix, funcaoDoPix, vendaDoPix } from '../../../../utils/pix-maquininha'

export default defineEventHandler(async (event) => {
  const c = ctx(event)
  const linha = await acharPix(c.orgId, getRouterParam(event, 'id') ?? '')
  exigirFuncao(event, funcaoDoPix(linha))
  const l = await cancelarPix(linha)
  return { situacao: l.situacao, erro: l.erro, conta: l.comanda_id ? await resumoDaComanda(c.orgId, l.comanda_id) : null, venda: await vendaDoPix(l) }
})
