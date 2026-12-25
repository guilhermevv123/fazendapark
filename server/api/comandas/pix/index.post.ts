/** POST /api/comandas/pix — gera o QR Code do Pix de uma venda avulsa. `{ pedido, valorCents }`. Ver utils/pix-maquininha.ts */
import { exigirFuncao, recusa, resumoDaComanda } from '../../../utils/comandas'
import { gerarPixDaVenda } from '../../../utils/pix-maquininha'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'pedido')
  const b = (await readBody<any>(event)) ?? {}
  if (!b.pedido || typeof b.pedido !== 'object') recusa('Pedido vazio. Escolha os itens de novo.', 'sem_itens')
  const l = await gerarPixDaVenda(c, b.pedido, Math.trunc(Number(b.valorCents)))
  return {
    id: l.id, situacao: l.situacao, valorCents: Number(l.valor_cents), copiaECola: l.copia_cola, segundos: l.segundos ?? 0,
    conta: l.comanda_id ? await resumoDaComanda(c.orgId, l.comanda_id) : null,
  }
})
