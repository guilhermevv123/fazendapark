/** POST /api/comandas/pix/:id/cancelar — apaga o QR. Se o cliente pagou no último instante, volta 'pago' com a venda. */
import { exigirFuncao, resumoDaComanda } from '../../../../utils/comandas'
import { acharPix, cancelarPix } from '../../../../utils/pix-maquininha'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'pedido')
  const l = await cancelarPix(await acharPix(c.orgId, getRouterParam(event, 'id') ?? ''))
  return { situacao: l.situacao, erro: l.erro, conta: l.comanda_id ? await resumoDaComanda(c.orgId, l.comanda_id) : null }
})
