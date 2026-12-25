/**
 * A VENDA AVULSA gravada de uma vez: conta própria + pedido + pagamento + fechamento. Tem dois
 * chamadores: a rota `venda-sem-cartao` (o atendente confirma como recebeu) e o Pix com QR Code
 * (`pix-maquininha.ts`, quando o Asaas diz que o dinheiro caiu). Repetir nunca vende duas vezes: o
 * pedido é reconhecido pelo `idLocal` e o pagamento pela `chave`.
 */
import { gravarPedido, type ContextoDaComanda, type PedidoDoTablet, recusa, registrar, reaisTexto, SQL_PAGO, SQL_TOTAL } from './comandas'
import { q, q1, tx } from './db'

const NOME_DA_FORMA: Record<string, string> = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito' }
const NOME_PADRAO = 'Venda avulsa'

export interface PagamentoDaVendaAvulsa { forma: string; valorCents: number; recebidoCents: number | null }

export async function registrarVendaAvulsa(a: {
  c: ContextoDaComanda
  pedido: PedidoDoTablet
  pagamentos: PagamentoDaVendaAvulsa[]
  chave: string
  /** só o servidor preenche: o preço que valia quando o QR foi gerado (o cliente já pagou por ele) */
  precos?: Record<string, number>
  /** id da cobrança no Asaas, quando foi pago pelo QR da maquininha */
  pixAsaas?: string
}): Promise<{ comandaId: string; lancamentoId: string; pagaPorOutro: boolean }> {
  const { c, pedido: p, pagamentos, chave } = a
  const idLocal = String(p.idLocal ?? '')
  const pagoAgora = pagamentos.reduce((s, x) => s + x.valorCents, 0)
  /** a conta já estava paga por OUTRO pagamento (não por esta chave) */
  let pagaPorOutro = false

  // repetição: o pedido já entrou numa tentativa anterior → usa a mesma conta (e não cria outra)
  const ja = await q1<{ comanda_id: string }>(
    `SELECT comanda_id FROM comanda_lancamentos WHERE org_id = $1 AND id_local = $2`, [c.orgId, idLocal])
  let comandaId = ja?.comanda_id ?? null
  let criada: string | null = null

  if (!comandaId) {
    const nome = String(p.cliente ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || NOME_PADRAO
    const nova = (await q<{ id: string; numero: number }>(
      `INSERT INTO comandas (org_id, nome, responsavel_nome, origem, dados_confirmados, limite_cents, menor_de_idade,
                             aberta_por, aberta_no_ponto)
       VALUES ($1,$2,$2,'atendimento',false,0,false,$3,(SELECT id FROM comanda_pontos WHERE org_id = $1 AND id::text = $4))
       RETURNING id, numero`,
      [c.orgId, nome, c.usuarioId, String(p.pontoId ?? '')]))[0]!
    criada = nova.id
    await registrar(null, c, {
      comandaId: nova.id, acao: 'abrir',
      descricao: `Conta ${nova.numero}: venda avulsa (sem pulseira), paga na hora`,
      detalhes: { origem: 'atendimento', semCartao: true },
    })
    comandaId = nova.id
  }

  // a conta criada aqui só existe por causa desta venda: se a venda não fechar, ela some inteira
  const desfazerCriada = async () => { if (criada) await q(`DELETE FROM comandas WHERE id = $1 AND org_id = $2`, [criada, c.orgId]) }

  let r
  try {
    r = await gravarPedido(c, { ...p, uid: null, comandaId, semInternet: false }, a.precos)
  } catch (e) { await desfazerCriada(); throw e }
  if (!r.ok) { await desfazerCriada(); recusa(r.mensagem, r.codigo, r.extra ?? {}) }
  // dois envios iguais ao mesmo tempo: o outro gravou primeiro → segue na conta dele
  if (criada && r.comandaId !== criada) { await desfazerCriada(); criada = null; comandaId = r.comandaId }

  try {
    await tx(async (cl) => {
      const conta = (await cl.query(`SELECT * FROM comandas WHERE org_id = $1 AND id = $2 FOR UPDATE`, [c.orgId, comandaId])).rows[0]
      if (!conta) recusa('A venda não foi encontrada. Faça de novo.', 'sem_conta')
      const repetido = (await cl.query(
        `SELECT 1 FROM comanda_historico WHERE comanda_id = $1 AND acao = 'pagamento' AND detalhes->>'chave' = $2 LIMIT 1`,
        [comandaId, chave])).rows[0]
      if (repetido) return // já pago numa tentativa anterior
      if (conta.situacao !== 'aberta') { pagaPorOutro = true; return }
      const { t, pg } = (await cl.query(`SELECT ${SQL_TOTAL} AS t, ${SQL_PAGO} AS pg FROM comandas c WHERE c.id = $1`, [comandaId])).rows[0]
      const falta = Math.max(Number(t) - Number(pg), 0)
      if (pagoAgora !== falta) {
        recusa(`O total desta venda é ${reaisTexto(falta)} (o preço pode ter mudado). Confira e receba de novo.`, 'valor_mudou', { totalCents: falta })
      }
      for (const x of pagamentos) {
        await cl.query(
          `INSERT INTO comanda_pagamentos (org_id, comanda_id, forma, valor_cents, recebido_cents, feito_por, aparelho, link_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [c.orgId, comandaId, x.forma, x.valorCents, x.recebidoCents, c.usuarioId, c.aparelho, c.linkId ?? null])
      }
      await registrar(cl, c, {
        comandaId, acao: 'pagamento',
        descricao: (a.pixAsaas ? 'Pago pelo QR Code do Pix (venda avulsa): ' : 'Pagamento na hora (venda avulsa): ') + pagamentos.map((x) => `${NOME_DA_FORMA[x.forma]} ${reaisTexto(x.valorCents)}`
          + (x.recebidoCents != null && x.recebidoCents > x.valorCents ? ` (recebeu ${reaisTexto(x.recebidoCents)}, troco ${reaisTexto(x.recebidoCents - x.valorCents)})` : '')).join(' + '),
        detalhes: { pagamentos, chave, semCartao: true, ...(a.pixAsaas ? { pixAsaas: a.pixAsaas } : {}) },
      })
      await cl.query(`UPDATE comandas SET situacao = 'paga', fechada_em = now(), fechada_por = $2 WHERE id = $1`, [comandaId, c.usuarioId])
      await registrar(cl, c, {
        comandaId, acao: 'fechar',
        descricao: `Conta ${conta.numero} fechada — venda avulsa, total ${reaisTexto(Number(t))}.`,
      })
    })
  } catch (e) {
    // o pagamento não entrou: a venda criada agora sai inteira (pedido junto), nada fica pela metade
    await desfazerCriada()
    throw e
  }

  return { comandaId: comandaId!, lancamentoId: r.lancamentoId, pagaPorOutro }
}
