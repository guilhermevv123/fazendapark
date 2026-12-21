/**
 * POST /api/comandas/venda-sem-cartao — VENDA SEM CARTÃO (20/12/2026, dono): o cliente (uma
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
import { gravarPedido, type PedidoDoTablet, exigirFuncao, recusa, registrar, reaisTexto, resumoDaComanda, SQL_PAGO, SQL_TOTAL } from '../../utils/comandas'
import { q, q1, tx } from '../../utils/db'

const FORMAS = ['dinheiro', 'pix', 'debito', 'credito'] as const
const NOME_DA_FORMA: Record<string, string> = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito' }
const NOME_PADRAO = 'Venda sem cartão'

export default defineEventHandler(async (event) => {
  // DESLIGADA (21/12/2026, dono: "todas as vendas devem passar no cartão NFC"). O botão saiu das telas;
  // aqui recusa também, pra maquininha com tela antiga não vender sem pulseira. O resto fica pra religar.
  recusa('Toda venda passa pelo cartão do cliente. Encoste o cartão para lançar.', 'sem_cartao_desligado')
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
  const pagoAgora = pagamentos.reduce((s, x) => s + x.valorCents, 0)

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
      [c.orgId, nome, c.usuarioId, String(p.pontoId ?? '')]))[0]
    criada = nova.id
    await registrar(null, c, {
      comandaId: nova.id, acao: 'abrir',
      descricao: `Conta ${nova.numero}: venda sem cartão (sem pulseira), paga na hora`,
      detalhes: { origem: 'atendimento', semCartao: true },
    })
    comandaId = nova.id
  }

  // a conta criada aqui só existe por causa desta venda: se a venda não fechar, ela some inteira
  const desfazerCriada = async () => { if (criada) await q(`DELETE FROM comandas WHERE id = $1 AND org_id = $2`, [criada, c.orgId]) }

  let r
  try {
    r = await gravarPedido(c, { ...p, uid: null, comandaId, semInternet: false })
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
      if (repetido || conta.situacao !== 'aberta') return // já pago numa tentativa anterior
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
        descricao: 'Pagamento na hora (venda sem cartão): ' + pagamentos.map((x) => `${NOME_DA_FORMA[x.forma]} ${reaisTexto(x.valorCents)}`
          + (x.recebidoCents != null && x.recebidoCents > x.valorCents ? ` (recebeu ${reaisTexto(x.recebidoCents)}, troco ${reaisTexto(x.recebidoCents - x.valorCents)})` : '')).join(' + '),
        detalhes: { pagamentos, chave, semCartao: true },
      })
      await cl.query(`UPDATE comandas SET situacao = 'paga', fechada_em = now(), fechada_por = $2 WHERE id = $1`, [comandaId, c.usuarioId])
      await registrar(cl, c, {
        comandaId, acao: 'fechar',
        descricao: `Conta ${conta.numero} fechada — venda sem cartão, total ${reaisTexto(Number(t))}.`,
      })
    })
  } catch (e) {
    // o pagamento não entrou: a venda criada agora sai inteira (pedido junto), nada fica pela metade
    await desfazerCriada()
    throw e
  }

  return { ok: true, conta: await resumoDaComanda(c.orgId, comandaId!), lancamentoId: r.lancamentoId }
})
