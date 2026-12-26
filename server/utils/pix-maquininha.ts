/**
 * PIX COM QR CODE NA MAQUININHA (25/12/2026, dono: "ela quer pagar no Pix; na hora já aparecer o QR
 * Code e a pessoa paga no banco dela"). Três usos:
 *  - FECHAR A CONTA (`gerarPixDaConta`): a conta toda, ou a parte de uma pessoa. O que será pago em
 *    cada conta fica no `pedido` da linha (`tipo: 'conta'`), e o pagamento entra por `pagar-conta.ts`;
 *  - VENDER INGRESSO (`gerarPixDoIngresso`): a venda inteira é conferida antes do QR e gravada quando o
 *    dinheiro cai (`tipo: 'ingresso'`, regras em `venda-de-ingresso.ts`);
 *  - venda avulsa (`gerarPixDaVenda`), desligada nas telas em 25/12/2026 à tarde.
 *
 *  1. `gerarPixDaVenda`: o SERVIDOR calcula o total, cria no Asaas um QR com esse valor (um pagamento
 *     só, vence em 10 min) e guarda o pedido com os preços do momento em `comanda_pix`;
 *  2. `conferirPix`: a tela pergunta a cada 3 s; o servidor pergunta ao Asaas. Pago → a venda entra
 *     pelo mesmo caminho da venda avulsa comum, já paga e fechada;
 *  3. `cancelarPix`: apaga o QR no Asaas e pergunta uma última vez (o cliente podia estar pagando);
 *  4. `varrerPixDaMaquininha`: de minuto em minuto, para o aparelho que saiu da tela.
 *
 * Dinheiro que entrou nunca some: se a venda não puder ser registrada (ou já tinha sido paga de outro
 * jeito), a linha fica em 'erro' com o motivo e sai no log.
 */
import {
  type ConfigAsaas, ErroAsaas, apagarQrPixEstatico, chavesPixDaConta, cobrancasDoQrPix, criarQrPixEstatico,
  pagamentoPeloAsaas, reaisParaCentavos,
} from './asaas'
import { type ContextoDaComanda, type PedidoDoTablet, reaisTexto, recusa, SQL_PAGO, SQL_TOTAL, valorPorPeso } from './comandas'
import { q, q1 } from './db'
import { registrarPagamentoDaConta } from './pagar-conta'
import { registrarVendaAvulsa } from './venda-avulsa'
import type { CorpoDaVendaDeIngresso, PixDeIngresso } from './venda-de-ingresso'

export const SEGUNDOS_DO_QR = 600
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PAGOS = new Set(['RECEIVED', 'CONFIRMED'])

/** o que este QR paga: quanto em cada conta (um grupo pode pagar várias de uma vez) */
export interface PagamentoPorPix { tipo: 'conta'; idLocal: string; contas: { id: string; numero: number; valorCents: number }[]; nota: string }
type AlvoDoPix = PedidoDoTablet | PagamentoPorPix | PixDeIngresso
const ehDaConta = (p: AlvoDoPix): p is PagamentoPorPix => (p as PagamentoPorPix)?.tipo === 'conta'
const ehDeIngresso = (p: AlvoDoPix): p is PixDeIngresso => (p as PixDeIngresso)?.tipo === 'ingresso'
/** quem pode mexer neste QR: o de conta é de quem recebe; o de ingresso, de quem abre conta; o avulso, de quem lança pedido */
export const funcaoDoPix = (l: LinhaDoPix) => ehDaConta(l.pedido) ? 'receber' as const : ehDeIngresso(l.pedido) ? 'abrir' as const : 'pedido' as const
/** a venda de ingresso puxa as rotas do balcão e da portaria: só carrega quando precisa dela */
const vendaDeIngresso = () => import('./venda-de-ingresso')

export interface LinhaDoPix {
  id: string; org_id: string; id_local: string; valor_cents: string | number; pedido: AlvoDoPix
  precos: Record<string, number>; contexto: ContextoDaComanda; qr_id: string; copia_cola: string
  situacao: 'esperando' | 'pago' | 'cancelado' | 'expirado' | 'erro'
  payment_id: string | null; comanda_id: string | null; erro: string | null; expira_em: Date; segundos?: number
}

const INDISPONIVEL = 'Não consegui gerar o QR Code agora.'

async function configDoAsaas(orgId: string): Promise<ConfigAsaas | null> {
  const org = await q1<any>(`SELECT asaas_api_key, asaas_env, asaas_wallet FROM organizations WHERE id = $1`, [orgId])
  if (!org || !pagamentoPeloAsaas(org).ok) return null
  return { apiKey: org.asaas_api_key, environment: org.asaas_env, walletId: org.asaas_wallet }
}

/** a chave Pix que recebe: a aleatória da conta (ou a primeira ativa). Guardada 1 h. */
const chaveGuardada = new Map<string, { chave: string; ate: number }>()
async function chavePix(orgId: string, cfg: ConfigAsaas): Promise<string | null> {
  const g = chaveGuardada.get(orgId)
  if (g && g.ate > Date.now()) return g.chave
  const ativas = (await chavesPixDaConta(cfg)).filter((k) => k.status === 'ACTIVE')
  const chave = (ativas.find((k) => k.type === 'EVP') ?? ativas[0])?.key ?? null
  if (chave) chaveGuardada.set(orgId, { chave, ate: Date.now() + 3600_000 })
  return chave
}

/** o total pelo cardápio de AGORA, com as recusas que o pedido daria (o cliente ainda não pagou) */
async function cotar(c: ContextoDaComanda, p: PedidoDoTablet) {
  if (!/^[0-9A-Za-z_-]{8,80}$/.test(String(p?.idLocal ?? ''))) recusa('Pedido sem identificação. Refaça o pedido.', 'pedido_invalido')
  const itens = (Array.isArray(p.itens) ? p.itens : []).map((i: any) => ({
    itemId: String(i?.itemId ?? ''), quantidade: Math.trunc(Number(i?.quantidade)), pesoGramas: Math.trunc(Number(i?.pesoGramas)) || 0,
  }))
  if (!itens.length || itens.some((i) => !UUID.test(i.itemId) || !(i.quantidade > 0 && i.quantidade <= 999))) {
    recusa('O pedido está vazio ou tem um item inválido. Refaça o pedido.', 'sem_itens')
  }
  const pontoId = String(p.pontoId ?? '')
  const [cardapio, ponto] = await Promise.all([
    q<any>(`SELECT id, nome, preco_cents, ativo, por_peso FROM comanda_itens WHERE org_id = $1 AND id = ANY($2::uuid[])`,
      [c.orgId, [...new Set(itens.map((i) => i.itemId))]]),
    UUID.test(pontoId) ? q1<any>(`SELECT id FROM comanda_pontos WHERE org_id = $1 AND id = $2 AND ativo`, [c.orgId, pontoId]) : null,
  ])
  if (!ponto) recusa('Escolha o local de venda no Menu antes de vender.', 'ponto_obrigatorio')
  if (c.pontos?.length && !c.pontos.includes(pontoId)) recusa('Você não atende neste local. Peça ao dono para mudar o seu local.', 'ponto_nao_permitido')
  const porId = new Map(cardapio.map((r: any) => [r.id, r]))
  let total = 0
  for (const i of itens) {
    const it = porId.get(i.itemId)
    if (!it) recusa('Um item do pedido não existe mais no cardápio. Refaça o pedido.', 'item_sumiu')
    if (!it.ativo) recusa(`${it.nome} saiu do cardápio.`, 'esgotado')
    if (it.por_peso && !(i.pesoGramas > 0 && i.pesoGramas <= 50000)) recusa(`Falta o peso de ${it.nome}.`, 'peso')
    total += it.por_peso ? valorPorPeso(Number(it.preco_cents), i.pesoGramas) : Number(it.preco_cents) * i.quantidade
  }
  if (total <= 0) recusa('Não há valor a pagar.', 'valor')
  return { total, precos: Object.fromEntries(cardapio.map((r: any) => [r.id, Number(r.preco_cents)])) as Record<string, number> }
}

export async function gerarPixDaVenda(c: ContextoDaComanda, p: PedidoDoTablet, valorNaTela: number): Promise<LinhaDoPix> {
  const { total, precos } = await cotar(c, p)
  if (valorNaTela !== total) {
    recusa(`O total desta venda é ${reaisTexto(total)} (o preço mudou). Volte ao pedido e confira.`, 'valor_mudou', { totalCents: total })
  }
  return gerarQr(c, { ...p, uid: null, comandaId: null, semInternet: false, pin: null } as PedidoDoTablet, total, precos, 'Fazenda Park - venda avulsa')
}

/** QR para pagar a conta (ou a parte de uma pessoa). Confere no banco quanto falta em cada uma. */
export async function gerarPixDaConta(c: ContextoDaComanda, b: any): Promise<LinhaDoPix> {
  const idLocal = String(b?.idLocal ?? '')
  if (!/^[0-9A-Za-z_-]{8,80}$/.test(idLocal)) recusa('Pagamento sem identificação. Volte e tente de novo.', 'pagamento_invalido')
  const pedidas = (Array.isArray(b?.contas) ? b.contas : []).slice(0, 30).map((x: any) => ({
    id: String(x?.id ?? ''), valorCents: Math.trunc(Number(x?.valorCents)), fechar: !!x?.fechar }))
  if (!pedidas.length || pedidas.some((x: any) => !UUID.test(x.id) || !(x.valorCents > 0)) || new Set(pedidas.map((x: any) => x.id)).size !== pedidas.length) {
    recusa('Não há valor a pagar.', 'valor')
  }
  const contas = new Map((await q<any>(
    `SELECT c.id, c.numero, c.situacao, GREATEST(${SQL_TOTAL} - ${SQL_PAGO}, 0) AS falta FROM comandas c WHERE c.org_id = $1 AND c.id = ANY($2::uuid[])`,
    [c.orgId, pedidas.map((x: any) => x.id)])).map((r: any) => [r.id, r]))
  for (const x of pedidas) {
    const r = contas.get(x.id)
    if (!r) recusa('Conta não encontrada.', 'sem_conta')
    if (!['aberta', 'nao_paga', 'cobrada'].includes(r.situacao)) recusa(`A conta ${r.numero} já está fechada.`, 'ja_fechada')
    // o cliente consumiu (ou alguém pagou) com esta tela aberta: o QR sairia com o valor errado
    if (x.valorCents > Number(r.falta) || (x.fechar && x.valorCents !== Number(r.falta))) {
      recusa(`Agora falta ${reaisTexto(Number(r.falta))} na conta ${r.numero}. Volte e confira o valor.`, 'valor_mudou', { faltaCents: Number(r.falta) })
    }
  }
  const alvo: PagamentoPorPix = { tipo: 'conta', idLocal, nota: String(b?.nota ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
    contas: pedidas.map((x: any) => ({ id: x.id, numero: Number(contas.get(x.id).numero), valorCents: x.valorCents })) }
  return gerarQr(c, alvo, alvo.contas.reduce((s, x) => s + x.valorCents, 0), {}, `Fazenda Park - conta ${alvo.contas[0]!.numero}`)
}

/** QR para vender ingresso. A venda passa por todas as travas ANTES: o cliente não paga o que não dá para vender. */
export async function gerarPixDoIngresso(c: ContextoDaComanda, b: any, valorNaTela: number): Promise<LinhaDoPix> {
  const chave = String(b?.chave ?? '')
  if (!UUID.test(chave)) recusa('Venda sem identificação. Volte e refaça.', 'venda_invalida')
  const corpo: CorpoDaVendaDeIngresso = { eventoId: String(b.eventoId ?? ''), itens: b.itens, chave, comprador: b.comprador ?? null, entrarAgora: b.entrarAgora === true }
  const total = await (await vendaDeIngresso()).conferirVendaDeIngresso(c, corpo)
  if (!(total > 0)) recusa('Não há valor a pagar.', 'valor')
  if (valorNaTela !== total) {
    recusa(`O total desta venda é ${reaisTexto(total)} (o preço mudou). Volte e escolha os ingressos de novo.`, 'valor_mudou', { totalCents: total })
  }
  return gerarQr(c, { tipo: 'ingresso', idLocal: chave, corpo }, total, {}, 'Fazenda Park - ingresso')
}

/** o recibo para a tela imprimir, quando este QR vendeu ingresso (null nos outros usos) */
export async function vendaDoPix(l: LinhaDoPix) {
  if (l.situacao !== 'pago' || !ehDeIngresso(l.pedido)) return null
  return (await vendaDeIngresso()).reciboDoIngressoPago(l.contexto, l.pedido)
}

async function gerarQr(c: ContextoDaComanda, p: AlvoDoPix, total: number, precos: Record<string, number>, descricao: string): Promise<LinhaDoPix> {
  // o mesmo pedido já tem QR valendo (a resposta se perdeu, ou a tela reabriu): devolve o mesmo
  const valendo = `SELECT *, extract(epoch FROM expira_em - now())::int AS segundos FROM comanda_pix
                    WHERE org_id = $1 AND id_local = $2 AND situacao = 'esperando'`
  const antes = await q1<LinhaDoPix>(valendo, [c.orgId, p.idLocal])
  // (na conta, só se for para as mesmas contas com os mesmos valores; no ingresso, o mesmo carrinho)
  const alvoDe = (x: AlvoDoPix) => ehDaConta(x) ? x.contas.map((k) => `${k.id}:${k.valorCents}`).join()
    : ehDeIngresso(x) ? [x.corpo.eventoId, x.corpo.comprador?.telefone, x.corpo.entrarAgora, ...(Array.isArray(x.corpo.itens) ? x.corpo.itens : [])
        .map((i: any) => `${i?.lotId}:${i?.ticketTypeId}:${i?.quantidade}:${i?.meia?.motivo}`)].join('|') : ''
  if (antes && Number(antes.valor_cents) === total && antes.segundos! > 60 && alvoDe(antes.pedido) === alvoDe(p)) return antes
  if (antes) {
    const r = await cancelarPix(antes)
    if (r.situacao === 'pago') return r
  }

  let qr: { id: string; payload: string }
  let cfg: ConfigAsaas | null = null
  try {
    cfg = await configDoAsaas(c.orgId)
    const chave = cfg && await chavePix(c.orgId, cfg)
    if (!cfg || !chave) recusa(INDISPONIVEL, 'pix_indisponivel')
    qr = await criarQrPixEstatico(cfg, {
      chavePix: chave, valorCents: total, descricao, segundos: SEGUNDOS_DO_QR,
      referencia: `maquininha:${p.idLocal}`,
    })
    if (!qr?.id || !qr?.payload) throw new Error('resposta sem QR')
  } catch (e: any) {
    if (e?.data?.codigo) throw e
    chaveGuardada.delete(c.orgId)
    console.error('[pix maquininha] QR não gerado:', e?.message ?? e)
    recusa(INDISPONIVEL, 'pix_indisponivel')
  }
  try {
    const nova = (await q<LinhaDoPix>(
      `INSERT INTO comanda_pix (org_id, id_local, valor_cents, pedido, precos, contexto, qr_id, copia_cola, expira_em)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9))
       ON CONFLICT DO NOTHING
       RETURNING *, extract(epoch FROM expira_em - now())::int AS segundos`,
      [c.orgId, p.idLocal, total, JSON.stringify(p),
        JSON.stringify(precos), JSON.stringify(c), qr.id, qr.payload, SEGUNDOS_DO_QR]))[0]
    if (nova) return nova
  } catch (e) {
    // sem a linha ninguém confere este QR: ele não pode ficar vivo
    await apagarQrPixEstatico(cfg!, qr.id).catch(() => {})
    throw e
  }
  // dois toques ao mesmo tempo: vale o QR que entrou primeiro; o outro é apagado
  await apagarQrPixEstatico(cfg!, qr.id).catch(() => {})
  return (await q1<LinhaDoPix>(valendo, [c.orgId, p.idLocal]))!
}

export async function acharPix(orgId: string, id: string): Promise<LinhaDoPix> {
  const l = UUID.test(id)
    ? await q1<LinhaDoPix>(`SELECT *, extract(epoch FROM expira_em - now())::int AS segundos FROM comanda_pix WHERE id = $1 AND org_id = $2`, [id, orgId])
    : null
  if (!l) recusa('Este Pix não foi encontrado. Gere outro QR Code.', 'pix_sumiu')
  return l
}

/** pergunta ao Asaas e, se pagou, registra a venda. Não pagou = devolve a linha como estava. */
export async function conferirPix(l: LinhaDoPix, cfgPronta?: ConfigAsaas | null): Promise<LinhaDoPix> {
  if (l.situacao === 'pago' || l.situacao === 'erro') return l
  const cfg = cfgPronta ?? await configDoAsaas(l.org_id)
  if (!cfg) return l
  const pagas = (await cobrancasDoQrPix(cfg, l.qr_id)).filter((x) => PAGOS.has(String(x.status)) && !x.deleted)
  if (!pagas.length) return l
  const pagamento = pagas[0]
  const recebido = pagas.reduce((s, x) => s + (reaisParaCentavos(x.value) ?? 0), 0)
  const terminar = async (situacao: 'pago' | 'erro', comandaId: string | null, erro: string | null) => {
    if (erro) console.error(`[pix maquininha] ATENÇÃO: Pix ${pagamento.id} de ${reaisTexto(recebido)} recebido e sem venda certa: ${erro}`)
    return (await q<LinhaDoPix>(
      `UPDATE comanda_pix SET situacao = $2, payment_id = $3, comanda_id = $4, erro = $5, pago_em = COALESCE(pago_em, now())
        WHERE id = $1 RETURNING *`, [l.id, situacao, pagamento.id, comandaId, erro]))[0]!
  }
  const valor = Number(l.valor_cents)
  if (recebido !== valor) return terminar('erro', null, `pagou ${reaisTexto(recebido)} num QR de ${reaisTexto(valor)}`)
  if (ehDaConta(l.pedido)) {
    const { contas, nota } = l.pedido
    try {
      for (const k of contas) {
        await registrarPagamentoDaConta(l.contexto, k.id, {
          pagamentos: [{ forma: 'pix', valorCents: k.valorCents, recebidoCents: null }], fechar: 'se_zerar', nota,
          chave: `pix:${l.qr_id}`, pixAsaas: pagamento.id })
      }
      return terminar('pago', contas[0]!.id, null)
    } catch (e: any) {
      const codigo = e?.data?.codigo
      if (!codigo && e?.statusCode !== 404) throw e // banco fora do ar: a próxima pergunta repete
      return terminar('erro', contas[0]!.id, ['ja_fechada', 'passou'].includes(codigo) && !/juntada/.test(String(e?.statusMessage))
        ? `a conta ${contas.map((k) => k.numero).join(', ')} já tinha sido paga de outro jeito (pago em dobro: devolver o Pix)`
        : e?.statusMessage ?? e?.message ?? 'o pagamento foi recusado')
    }
  }
  if (ehDeIngresso(l.pedido)) {
    const { venderIngressoPago, reciboDoIngressoPago } = await vendaDeIngresso()
    let v: { pedidoId: string; pagaPorOutro: boolean }
    try {
      v = await venderIngressoPago(l.contexto, l.pedido, valor, pagamento.id, l.id)
    } catch (e: any) {
      // recusa de regra (esgotou, preço mudou) não se resolve tentando de novo; banco fora do ar, sim
      if (!(e?.statusCode >= 400 && e.statusCode < 500)) throw e
      return terminar('erro', null, `${e?.statusMessage ?? 'a venda do ingresso foi recusada'} (devolver o Pix)`)
    }
    if (v.pagaPorOutro) return terminar('erro', null, 'o ingresso já tinha sido pago de outro jeito (pago em dobro: devolver o Pix)')
    await q(`UPDATE comanda_pix SET pedido = pedido || jsonb_build_object('pedidoId', $2::text) WHERE id = $1`, [l.id, v.pedidoId])
    const paga = await terminar('pago', null, null)
    // a entrada e o WhatsApp já aqui: se foi a varredura, não há tela esperando para fazer isto
    await reciboDoIngressoPago(l.contexto, paga.pedido as PixDeIngresso)
      .catch((e) => console.error('[pix maquininha] ingresso vendido, mas a entrada não foi dada agora:', e?.message ?? e))
    return paga
  }
  try {
    const v = await registrarVendaAvulsa({
      c: l.contexto, pedido: l.pedido, precos: l.precos, chave: `pix:${l.qr_id}`, pixAsaas: pagamento.id,
      pagamentos: [{ forma: 'pix', valorCents: valor, recebidoCents: null }],
    })
    if (v.pagaPorOutro) return terminar('erro', v.comandaId, 'a venda já tinha sido paga de outro jeito (pago em dobro: devolver o Pix)')
    return terminar('pago', v.comandaId, null)
  } catch (e: any) {
    // recusa de regra não se resolve tentando de novo; banco fora do ar, sim (a próxima pergunta repete)
    if (!e?.data?.codigo) throw e
    return terminar('erro', null, e?.statusMessage ?? e?.message ?? 'a venda foi recusada')
  }
}

/** a tela pergunta a cada 3 s; perguntas coladas (dois aparelhos, toque repetido) viram uma só */
const emVoo = new Map<string, Promise<LinhaDoPix>>()
export function conferirPixUmaVez(l: LinhaDoPix): Promise<LinhaDoPix> {
  const ja = emVoo.get(l.id)
  if (ja) return ja
  const p = conferirPix(l).finally(() => emVoo.delete(l.id))
  emVoo.set(l.id, p)
  return p
}

export async function cancelarPix(l: LinhaDoPix): Promise<LinhaDoPix> {
  if (l.situacao !== 'esperando') return l
  const cfg = await configDoAsaas(l.org_id)
  if (cfg) {
    try { await apagarQrPixEstatico(cfg, l.qr_id) } catch (e) {
      if (!(e instanceof ErroAsaas && e.status === 404)) console.warn('[pix maquininha] QR não apagado (vence sozinho):', (e as any)?.message)
    }
    // o cliente podia estar confirmando no banco: pergunta depois de apagar
    const r = await conferirPix(l, cfg).catch(() => l)
    if (r.situacao !== 'esperando') return r
  }
  const x = (await q<LinhaDoPix>(`UPDATE comanda_pix SET situacao = 'cancelado' WHERE id = $1 AND situacao = 'esperando' RETURNING *`, [l.id]))[0]
  return x ?? acharPix(l.org_id, l.id)
}

/** até 15 min depois do vencimento ainda pergunta: o aviso do banco pode atrasar, o QR cancelado pode ter sido pago no vão */
export async function varrerPixDaMaquininha(ate = Date.now() + 15_000): Promise<number> {
  const abertos = await q<LinhaDoPix>(
    `SELECT * FROM comanda_pix WHERE situacao IN ('esperando', 'cancelado', 'expirado') AND expira_em > now() - interval '15 minutes'
      ORDER BY criado_em LIMIT 60`)
  let vendas = 0
  for (const l of abertos) {
    if (Date.now() > ate) break
    try {
      if ((await conferirPixUmaVez(l)).situacao === 'pago') vendas++
    } catch (e: any) { console.warn(`[pix maquininha] varredura: ${l.id}: ${e?.message ?? e}`) }
  }
  await q(`UPDATE comanda_pix SET situacao = 'expirado' WHERE situacao = 'esperando' AND expira_em < now() - interval '1 minute'`)
  return vendas
}
