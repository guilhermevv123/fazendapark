/**
 * POST /api/comandas/conta/<id>/pagar — registra COMO o cliente pagou (o dinheiro passa na
 * maquininha do parque) e, se `fechar`, fecha a conta e solta a pulseira.
 *
 * `{ pagamentos: [{ forma, valorCents, recebidoCents? }], fechar: boolean }`
 *
 * Fechar exige a conta zerada (o que foi pago agora + antes = o total). Pagamento dividido
 * (parte no dinheiro, parte no cartão) vem como várias linhas. Conta que estava "não paga"
 * ou "cobrada" vira "paga depois" — a história de que ela saiu sem pagar continua.
 *
 * Conta dividida entre várias pessoas (01/12): cada pessoa é uma chamada com `fechar: false`, e a
 * última fecha. `nota` (opcional, até 200 letras) diz no histórico qual parte foi
 * ("Divisão em partes iguais — parte 2 de 4").
 */
import { exigirRecebimento, pixSoPeloQr, recusa, resumoDaComanda } from '../../../../utils/comandas'
import { registrarPagamentoDaConta } from '../../../../utils/pagar-conta'

const FORMAS = ['dinheiro', 'pix', 'debito', 'credito'] as const

export default defineEventHandler(async (event) => {
  const c = await exigirRecebimento(event)
  const id = String(getRouterParam(event, 'id') ?? '')
  const b = (await readBody<{ pagamentos?: any[]; fechar?: boolean; nota?: string; chave?: string }>(event)) ?? {}
  // chave da tentativa (auditoria 19/12): a maquininha repete a MESMA chave quando a resposta se
  // perde; o mesmo pagamento nunca entra duas vezes (conta dividida, internet caindo no meio)
  const chave = typeof b.chave === 'string' && /^[\w:-]{8,200}$/.test(b.chave) ? b.chave : null
  const nota = String(b.nota ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const pagamentos = (Array.isArray(b.pagamentos) ? b.pagamentos : []).map((p) => ({
    forma: String(p?.forma ?? ''),
    valorCents: Math.trunc(Number(p?.valorCents)),
    recebidoCents: p?.recebidoCents == null || p?.recebidoCents === '' ? null : Math.trunc(Number(p.recebidoCents)),
  }))
  for (const p of pagamentos) {
    if (!FORMAS.includes(p.forma as any)) recusa('Escolha a forma de pagamento: dinheiro, Pix, débito ou crédito.', 'forma')
    if (!Number.isInteger(p.valorCents) || p.valorCents <= 0) recusa('Valor do pagamento inválido.', 'valor')
    if (p.recebidoCents != null && (p.forma !== 'dinheiro' || p.recebidoCents < p.valorCents)) {
      recusa('O valor recebido em dinheiro não pode ser menor que o valor pago.', 'recebido')
    }
  }
  pixSoPeloQr(c, pagamentos.map((p) => p.forma))
  if (!pagamentos.length && !b.fechar) recusa('Nenhum pagamento informado.', 'sem_pagamento')

  await registrarPagamentoDaConta(c, id, { pagamentos, fechar: !!b.fechar, nota, chave })

  return { conta: await resumoDaComanda(c.orgId, id) }
})
