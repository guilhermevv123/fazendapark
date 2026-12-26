/**
 * POST /api/comandas/venda-sem-cartao — VENDA AVULSA (20/12/2026, dono; desligada em 21/12 e
 * religada em 25/12/2026: "vai ter lá venda avulsa, registrar a venda como se fosse normal"): o cliente (uma
 * criança, alguém sem pulseira) não quer passar cartão. O atendente escolhe os itens, recebe na
 * hora e pronto: fica registrado como uma conta própria, já paga e fechada, sem pulseira.
 *
 * `{ pedido: PedidoDoTablet (sem uid), pagamentos: [{ forma, valorCents, recebidoCents? }], chave }`
 *
 * O pedido passa pelas MESMAS regras do pedido normal (`gravarPedido`: preço do servidor, produto
 * desligado, local de venda obrigatório, local do funcionário). Depois o pagamento tem de bater
 * certinho com o total que o servidor calculou; se não bater (preço mudou no meio), nada fica
 * gravado e a tela mostra o total novo.
 *
 * Repetir a mesma chamada (a internet caiu e a resposta se perdeu) nunca vende duas vezes: o
 * pedido é reconhecido pelo `idLocal` e o pagamento pela `chave`.
 */
import { type PedidoDoTablet, exigirFuncao, pixSoPeloQr, recusa, resumoDaComanda } from '../../utils/comandas'
import { registrarVendaAvulsa } from '../../utils/venda-avulsa'

const FORMAS = ['dinheiro', 'pix', 'debito', 'credito'] as const

export default defineEventHandler(async (event) => {
  // quem lança pedido vende sem cartão (balcão incluído): é o mesmo atendimento, só que pago na hora
  const c = exigirFuncao(event, 'pedido')
  const b = (await readBody<{ pedido?: PedidoDoTablet; pagamentos?: any[]; chave?: string }>(event)) ?? {}
  const p = b.pedido
  if (!p || typeof p !== 'object') recusa('Pedido vazio. Escolha os itens de novo.', 'sem_itens')
  const idLocal = String(p.idLocal ?? '')
  const chave = typeof b.chave === 'string' && /^[\w:-]{8,200}$/.test(b.chave) ? b.chave : `venda:${idLocal}`
  const pagamentos = (Array.isArray(b.pagamentos) ? b.pagamentos : []).map((x) => ({
    forma: String(x?.forma ?? ''),
    valorCents: Math.trunc(Number(x?.valorCents)),
    recebidoCents: x?.recebidoCents == null || x?.recebidoCents === '' ? null : Math.trunc(Number(x.recebidoCents)),
  }))
  if (!pagamentos.length) recusa('Escolha como o cliente pagou.', 'sem_pagamento')
  for (const x of pagamentos) {
    if (!FORMAS.includes(x.forma as any)) recusa('Escolha a forma de pagamento: dinheiro, Pix, débito ou crédito.', 'forma')
    if (!Number.isInteger(x.valorCents) || x.valorCents <= 0) recusa('Valor do pagamento inválido.', 'valor')
    if (x.recebidoCents != null && (x.forma !== 'dinheiro' || x.recebidoCents < x.valorCents)) {
      recusa('O valor recebido em dinheiro não pode ser menor que o valor pago.', 'recebido')
    }
  }

  pixSoPeloQr(c, pagamentos.map((x) => x.forma))

  const r = await registrarVendaAvulsa({ c, pedido: p, pagamentos, chave })
  return { ok: true, conta: await resumoDaComanda(c.orgId, r.comandaId), lancamentoId: r.lancamentoId }
})
