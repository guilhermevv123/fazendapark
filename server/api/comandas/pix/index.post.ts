/**
 * POST /api/comandas/pix — gera o QR Code do Pix. Ver utils/pix-maquininha.ts
 *  - `{ conta: { idLocal, contas: [{ id, valorCents, fechar }], nota? } }`: pagar a conta (ou a parte de uma pessoa);
 *  - `{ ingresso: { eventoId, itens, chave, comprador, entrarAgora }, valorCents }`: vender ingresso;
 *  - `{ pedido, valorCents }`: venda avulsa.
 */
import { exigirFuncao, exigirRecebimento, recusa, resumoDaComanda } from '../../../utils/comandas'
import { gerarPixDaConta, gerarPixDaVenda, gerarPixDoIngresso, vendaDoPix } from '../../../utils/pix-maquininha'

export default defineEventHandler(async (event) => {
  const b = (await readBody<any>(event)) ?? {}
  const daConta = !!b.conta && typeof b.conta === 'object'
  const deIngresso = !daConta && !!b.ingresso && typeof b.ingresso === 'object'
  const c = daConta ? await exigirRecebimento(event) : exigirFuncao(event, deIngresso ? 'abrir' : 'pedido')
  if (!daConta && !deIngresso && (!b.pedido || typeof b.pedido !== 'object')) recusa('Pedido vazio. Escolha os itens de novo.', 'sem_itens')
  const l = daConta ? await gerarPixDaConta(c, b.conta)
    : deIngresso ? await gerarPixDoIngresso(c, b.ingresso, Math.trunc(Number(b.valorCents)))
      : await gerarPixDaVenda(c, b.pedido, Math.trunc(Number(b.valorCents)))
  return {
    id: l.id, situacao: l.situacao, erro: l.erro ?? null, valorCents: Number(l.valor_cents), copiaECola: l.copia_cola, segundos: l.segundos ?? 0,
    conta: l.comanda_id ? await resumoDaComanda(c.orgId, l.comanda_id) : null, venda: await vendaDoPix(l),
  }
})
