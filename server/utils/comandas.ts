/**
 * Comandas (055) — consumo com pulseira NFC, pago no fim do dia.
 *
 * Tudo da comanda passa por este arquivo: quem pode o quê, a conta (total, pago, falta),
 * o vínculo pulseira↔conta, o lançamento que chega do tablet (com ou sem internet) e a
 * linha do tempo. As rotas em `server/api/comandas/` só leem o pedido, chamam daqui e
 * respondem.
 *
 * ## As três regras que seguram o resto
 *
 * 1. **A pulseira não guarda nada.** Ela é o número que o leitor digita. A conta é a
 *    comanda; a pulseira só aponta pra ela enquanto o vínculo está aberto. Pagou → o
 *    vínculo fecha → a próxima leitura daquela pulseira vê uma pulseira LIVRE.
 * 2. **Nada some.** Item errado vira cancelado (quem, quando, motivo); pagamento errado
 *    vira anulado; conta juntada aponta pra onde foi. Todo ato vai pra `comanda_historico`.
 * 3. **O pedido do tablet sobe uma vez só.** O `id_local` nasce no tablet; reenviar o
 *    mesmo pedido (internet que vai e volta) devolve o que já foi gravado, sem lançar de
 *    novo. Pedido que chega depois de a conta fechar NÃO é recusado: entra marcado como
 *    pendência pro gerente decidir.
 *
 * Dinheiro em centavos inteiros, como em todo o sistema.
 */
import bcrypt from 'bcryptjs'
import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'
import type { PoolClient } from 'pg'
import { q, q1, tx } from './db'

/**
 * `abertura` e `balcao` (061, 15/12): maquininha de UMA função. Ficam abaixo do atendente na
 * escada (não veem Contas de hoje nem caixa) e as rotas de ação conferem com `exigirFuncao`.
 */
export type Nivel = 'abertura' | 'balcao' | 'atendente' | 'caixa' | 'gerente'
export const NIVEIS: Nivel[] = ['abertura', 'balcao', 'atendente', 'caixa', 'gerente']
const ORDEM: Record<Nivel, number> = { abertura: 0, balcao: 0, atendente: 1, caixa: 2, gerente: 3 }
export const NOME_DO_NIVEL: Record<Nivel, string> = {
  abertura: 'Abertura de conta', balcao: 'Balcão', atendente: 'Atendente', caixa: 'Caixa', gerente: 'Gerente',
}

/** As três coisas que a maquininha faz. Quem tem nível de atendente pra cima faz todas. */
export type Funcao = 'abrir' | 'pedido' | 'receber'
const SO_FAZ: Partial<Record<Nivel, Funcao>> = { abertura: 'abrir', balcao: 'pedido' }
export function nivelFaz(nivel: Nivel, funcao: Funcao): boolean {
  const so = SO_FAZ[nivel]
  return so ? so === funcao : ORDEM[nivel] >= 1
}

export function nivelCobre(tem: Nivel, precisa: Nivel): boolean {
  return ORDEM[tem] >= ORDEM[precisa]
}

export interface ContextoDaComanda {
  orgId: string
  usuarioId: string
  nome: string
  email: string
  nivel: Nivel
  master: boolean
  aparelho: string | null
  /** entrou pelo link do funcionário (não é usuário do sistema): o id do link */
  linkId?: string | null
  /** entrou como maquininha pareada (062, sem login): o id dela */
  maquininhaId?: string | null
  /** os locais de venda em que esta pessoa atende (056); null = todos */
  pontos?: string[] | null
  /** maquininha marcada no painel para vender ingresso presencial (065) */
  vendeIngresso?: boolean
}

export interface ConfigDaComanda {
  ativo: boolean
  limitePadraoCents: number
  atendenteFechaConta: boolean
  minutosParaDesfazer: number
  avisoContaAltaCents: number
  exigeCodigoWhatsapp: boolean
  /** "HH:MM", horário da Bahia: a partir daí o resumo do dia conta quem saiu sem pagar */
  horaFechamento: string
  /** quanto o ingresso comprado na maquininha custa A MAIS que no site (065; dono: "R$ 10 mais caro") */
  acrescimoPresencialCents: number
}

export const CONFIG_PADRAO: ConfigDaComanda = {
  ativo: false,
  limitePadraoCents: 70000, // R$ 700 por cartão (o dono, 20/12/2026; antes: sem limite). Muda em Equipe e regras
  atendenteFechaConta: true, // atendente e caixa fecham conta (o dono, 11/11/2026)
  minutosParaDesfazer: 5,
  avisoContaAltaCents: 50000,
  exigeCodigoWhatsapp: true,
  horaFechamento: '18:00',
  acrescimoPresencialCents: 1000,
}

/*
 * Velocidade (19/12/2026): o servidor (EUA) e o banco (São Paulo) ficam a ~120 ms um do outro, e a
 * config era lida 2 a 3 vezes em TODA chamada da maquininha. Fica guardada aqui por poucos
 * segundos; quem grava a config (`config.post.ts`) esquece a cópia na hora.
 */
const CONFIG_GUARDADA_MS = 10_000
const configs = new Map<string, { em: number; config: ConfigDaComanda }>()
export function esquecerConfigDaComanda(orgId: string) { configs.delete(orgId) }

export async function configDaComanda(orgId: string): Promise<ConfigDaComanda> {
  const guardada = configs.get(orgId)
  if (guardada && Date.now() - guardada.em < CONFIG_GUARDADA_MS) return { ...guardada.config }
  const config = await lerConfigDaComanda(orgId)
  configs.set(orgId, { em: Date.now(), config })
  return { ...config }
}

/*
 * A maquininha pelo segredo (o porteiro, `middleware/04.comandas.ts`): também era uma ida ao banco
 * em toda chamada. Guardada por poucos segundos; liberar, editar ou desligar no painel
 * (`gestao/maquininhas.post.ts`) esquece tudo na hora.
 */
const MAQUININHA_GUARDADA_MS = 10_000
const maquininhas = new Map<string, { em: number; linha: any | null }>()
export function esquecerMaquininhas() { maquininhas.clear() }
export async function maquininhaPeloSegredo(tokenHash: string): Promise<any | null> {
  const guardada = maquininhas.get(tokenHash)
  if (guardada && Date.now() - guardada.em < MAQUININHA_GUARDADA_MS) return guardada.linha
  const linha = await q1<any>(
    `SELECT id, org_id, aparelho, codigo, nome, nivel, liberada_por, ultimo_uso_em, vende_ingresso
       FROM comanda_maquininhas WHERE token_hash = $1 AND desativada_em IS NULL`, [tokenHash])
  // só guarda a liberada (com função): a que espera o gerente pergunta a cada 4 s e precisa ver na hora
  if (linha?.nivel) maquininhas.set(tokenHash, { em: Date.now(), linha })
  else maquininhas.delete(tokenHash)
  if (maquininhas.size > 500) maquininhas.clear()
  return linha ?? null
}

async function lerConfigDaComanda(orgId: string): Promise<ConfigDaComanda> {
  const r = await q1<any>(`SELECT * FROM comanda_config WHERE org_id = $1`, [orgId])
  if (!r) return { ...CONFIG_PADRAO }
  return {
    ativo: r.ativo,
    limitePadraoCents: Number(r.limite_padrao_cents),
    atendenteFechaConta: r.atendente_fecha_conta,
    minutosParaDesfazer: r.minutos_para_desfazer,
    avisoContaAltaCents: Number(r.aviso_conta_alta_cents),
    exigeCodigoWhatsapp: r.exige_codigo_whatsapp,
    horaFechamento: r.hora_fechamento ?? CONFIG_PADRAO.horaFechamento,
    acrescimoPresencialCents: r.acrescimo_presencial_cents == null ? CONFIG_PADRAO.acrescimoPresencialCents : Number(r.acrescimo_presencial_cents),
  }
}

/** O contexto que o `middleware/04.comandas.ts` deixou. Explode se a rota escapou dele. */
export function ctx(event: H3Event): ContextoDaComanda {
  const c = (event.context as any).comanda as ContextoDaComanda | undefined
  if (!c) throw new Error('comandas: rota sem o porteiro de /api/comandas')
  return c
}

/** Recusa com a frase que o atendente entende. */
export function exigirNivel(event: H3Event, precisa: Nivel): ContextoDaComanda {
  const c = ctx(event)
  if (!nivelCobre(c.nivel, precisa)) {
    const nome = { abertura: 'abertura de conta', balcao: 'balcão', atendente: 'atendente', caixa: 'caixa', gerente: 'gerente' }[precisa]
    throw createError({ statusCode: 403, statusMessage: `Isto é do ${nome}. Chame o gerente.` })
  }
  return c
}

/** Maquininha de uma função só (abertura / balcão) recusa o resto com a frase certa. */
export function exigirFuncao(event: H3Event, funcao: Funcao): ContextoDaComanda {
  const c = ctx(event)
  if (!nivelFaz(c.nivel, funcao)) {
    const frase = { abrir: 'Esta maquininha não abre conta.', pedido: 'Esta maquininha não lança pedido.', receber: 'Esta maquininha não recebe pagamento.' }[funcao]
    throw createError({ statusCode: 403, statusMessage: `${frase} Use a maquininha certa ou chame o gerente.` })
  }
  return c
}

/** Receber pagamento: a função 'receber' e, conforme a regra da casa, só do caixa para cima. */
export async function exigirRecebimento(event: H3Event): Promise<ContextoDaComanda> {
  const c = exigirFuncao(event, 'receber')
  if (!nivelCobre(c.nivel, 'caixa') && !(await configDaComanda(c.orgId)).atendenteFechaConta) {
    recusa('Fechar conta é no caixa. Peça ao cliente para passar no caixa.', 'so_caixa')
  }
  return c
}

/** Erro de regra (não de sistema): 422 com a mensagem e um código pra tela decidir o que mostrar. */
export function recusa(mensagem: string, codigo: string, extra: Record<string, unknown> = {}): never {
  throw createError({ statusCode: 422, statusMessage: mensagem, data: { codigo, ...extra } })
}

/**
 * Pix na maquininha só entra pelo QR Code, confirmado pelo Asaas (25/12/2026, dono: "deixa só na
 * gestão"). Anotar à mão, só no painel.
 */
export function pixSoPeloQr(c: Pick<ContextoDaComanda, 'maquininhaId' | 'linkId'>, formas: string[]): void {
  if ((c.maquininhaId || c.linkId) && formas.includes('pix')) {
    recusa('Na maquininha, o Pix só entra pelo QR Code. Se o cliente pagou de outro jeito, chame a gestão.', 'pix_so_qr')
  }
}

/* ------------------------------------------------------------------ PIN do gerente */

/**
 * Quem pode liberar o que passa da regra (limite, +18 em menor, correção, desfazer fora do
 * prazo): só quem está logado como GERENTE (ou o dono). O PIN de gerente saiu (pedido do dono,
 * 27/11/2026): o atendente não libera nada, chama o gerente. `pin` é ignorado (tablets antigos).
 */
export async function liberacaoDoGerente(
  c: ContextoDaComanda, _pin?: unknown,
): Promise<{ id: string; nome: string } | null> {
  return c.nivel === 'gerente' ? { id: c.usuarioId, nome: c.nome } : null
}

export async function exigirGerente(c: ContextoDaComanda, pin: unknown) {
  const g = await liberacaoDoGerente(c, pin)
  if (!g) recusa('Só o gerente pode fazer isto. Chame o gerente.', 'precisa_gerente')
  return g
}

/* ------------------------------------------------------------------ linha do tempo */

export interface Registro {
  comandaId?: string | null
  acao: string
  descricao: string
  detalhes?: Record<string, unknown> | null
}

export async function registrar(cl: PoolClient | null, c: ContextoDaComanda, r: Registro) {
  const sql = `INSERT INTO comanda_historico (org_id, comanda_id, quem, quem_nome, aparelho, acao, descricao, detalhes)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`
  const par = [c.orgId, r.comandaId ?? null, c.usuarioId, c.nome, c.aparelho, r.acao, r.descricao,
    r.detalhes ? JSON.stringify(r.detalhes) : null]
  if (cl) await cl.query(sql, par)
  else await q(sql, par)
}

/* ------------------------------------------------------------------ a conta */

/** Expressões da conta, num lugar só. `c` é o alias de `comandas`. */
export const SQL_TOTAL_ITENS = `COALESCE((SELECT SUM(i.preco_cents * i.quantidade - i.desconto_cents)
  FROM comanda_lancamento_itens i WHERE i.comanda_id = c.id AND NOT i.cancelado), 0)`
export const SQL_TOTAL = `GREATEST(${SQL_TOTAL_ITENS} - c.desconto_cents, 0)`
export const SQL_PAGO = `COALESCE((SELECT SUM(p.valor_cents) FROM comanda_pagamentos p
  WHERE p.comanda_id = c.id AND NOT p.anulado), 0)`
export const SQL_PULSEIRA_ATIVA = `(SELECT pu.uid FROM comanda_vinculos v JOIN comanda_pulseiras pu ON pu.id = v.pulseira_id
  WHERE v.comanda_id = c.id AND v.fim_em IS NULL ORDER BY v.inicio_em DESC LIMIT 1)`

export interface ResumoDaConta {
  id: string
  numero: number
  situacao: string
  nome: string
  responsavelNome: string
  responsavelTelefone: string | null
  dadosConfirmados: boolean
  origem: string
  orderId: string | null
  menorDeIdade: boolean
  limiteCents: number
  totalCents: number
  pagoCents: number
  faltaCents: number
  abertaEm: string
  fechadaEm: string | null
  pulseira: string | null
  ultimoPedidoEm: string | null
  /** a venda inteira foi cancelada (teste ou erro): continua no histórico, fora dos totais */
  tirada?: boolean
}

export const SQL_RESUMO = `
  SELECT c.id, c.numero, c.situacao, c.nome, c.responsavel_nome, c.responsavel_telefone,
         c.dados_confirmados, c.origem, c.order_id, c.menor_de_idade, c.limite_cents,
         c.aberta_em, c.fechada_em,
         ${SQL_TOTAL} AS total_cents, ${SQL_PAGO} AS pago_cents, ${SQL_PULSEIRA_ATIVA} AS pulseira,
         -- venda tirada (teste/erro): fechada, com itens, e todos cancelados
         (c.situacao = 'paga' AND EXISTS (SELECT 1 FROM comanda_lancamento_itens x WHERE x.comanda_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM comanda_lancamento_itens x WHERE x.comanda_id = c.id AND NOT x.cancelado)) AS tirada,
         (SELECT MAX(l.feito_em) FROM comanda_lancamentos l WHERE l.comanda_id = c.id) AS ultimo_pedido_em
    FROM comandas c`

export function resumoDaLinha(r: any): ResumoDaConta {
  const total = Number(r.total_cents)
  const pago = Number(r.pago_cents)
  return {
    id: r.id,
    numero: Number(r.numero),
    situacao: r.situacao,
    nome: r.nome,
    responsavelNome: r.responsavel_nome,
    responsavelTelefone: r.responsavel_telefone,
    dadosConfirmados: r.dados_confirmados,
    origem: r.origem,
    orderId: r.order_id,
    menorDeIdade: r.menor_de_idade,
    limiteCents: Number(r.limite_cents),
    totalCents: total,
    pagoCents: pago,
    faltaCents: Math.max(total - pago, 0),
    abertaEm: r.aberta_em,
    fechadaEm: r.fechada_em,
    pulseira: r.pulseira ?? null,
    ultimoPedidoEm: r.ultimo_pedido_em ?? null,
    tirada: !!r.tirada && pago === 0,
  }
}

export async function resumoDaComanda(orgId: string, id: string, cl?: PoolClient): Promise<ResumoDaConta | null> {
  const sql = `${SQL_RESUMO} WHERE c.org_id = $1 AND c.id = $2`
  const r = cl ? (await cl.query(sql, [orgId, id])).rows[0] : await q1<any>(sql, [orgId, id])
  return r ? resumoDaLinha(r) : null
}

/** Segue `juntada_em` até a conta que recebeu tudo (máx. 10 saltos, pra nunca girar em círculo). */
export async function contaFinal(cl: PoolClient, orgId: string, id: string): Promise<string> {
  let atual = id
  for (let i = 0; i < 10; i++) {
    const r = (await cl.query(`SELECT situacao, juntada_em FROM comandas WHERE org_id = $1 AND id = $2`, [orgId, atual])).rows[0]
    if (!r || r.situacao !== 'juntada' || !r.juntada_em) return atual
    atual = r.juntada_em
  }
  return atual
}

/* ------------------------------------------------------------------ pulseira */

/** Normaliza o que o leitor digitou. Só letras e números; o zero da frente fica. */
/**
 * Confere o PIN do link do funcionário (o link sozinho não abre). Certo: fica lembrado 10 min
 * na memória para o tablet não pagar o bcrypt a cada 6 s.
 *
 * Chute de PIN: a tentativa é RESERVADA no banco (um UPDATE atômico) ANTES de conferir — mandar
 * vários palpites ao mesmo tempo não escapa da conta. 5 erros travam o link 15 min; 20 erros no
 * total desligam o link de vez (o gerente gera outro). O PIN certo zera só os 5 da vez.
 */
export async function conferirPinDoLink(link: { id: string; pin_hash: string | null }, bruto: unknown) {
  const negar = (mensagem: string, codigo: string): never => {
    throw createError({ statusCode: 401, statusMessage: mensagem, data: { codigo } })
  }
  if (!link.pin_hash) negar('Este código é antigo e não tem PIN. Peça um código novo ao gerente.', 'link_sem_pin')
  const pin = String(bruto ?? '').replace(/\D/g, '')
  if (pin.length !== 4) negar('Digite o seu PIN de 4 números.', 'pin')
  const chave = `${link.id}:${hashDoLink(link.pin_hash + pin)}`
  if ((pinsDoLink.get(chave) ?? 0) > Date.now()) return

  // reserva a tentativa: só passa quem não está travado e ainda tem tentativa
  const vez = await q1<{ erros_pin: number }>(
    `UPDATE comanda_links SET erros_pin = erros_pin + 1, erros_total = erros_total + 1
      WHERE id = $1 AND desativado_em IS NULL AND (travado_ate IS NULL OR travado_ate <= now()) AND erros_pin < 5
      RETURNING erros_pin`, [link.id])
  if (!vez) negar('PIN errado muitas vezes. Espere 15 minutos ou peça ao gerente um código novo.', 'pin_travado')

  if (await bcrypt.compare(pin, link.pin_hash!)) {
    pinsDoLink.set(chave, Date.now() + 10 * 60_000)
    // acertou: devolve a tentativa reservada (não conta como erro) e zera os erros da vez
    await q(`UPDATE comanda_links SET erros_pin = 0, erros_total = GREATEST(erros_total - 1, 0) WHERE id = $1`, [link.id])
    return
  }
  const r = await q1<any>(
    `UPDATE comanda_links
        SET travado_ate = CASE WHEN erros_pin >= 5 THEN now() + interval '15 minutes' ELSE travado_ate END,
            erros_pin = CASE WHEN erros_pin >= 5 THEN 0 ELSE erros_pin END,
            desativado_em = CASE WHEN erros_total >= 20 THEN now() ELSE desativado_em END
      WHERE id = $1 RETURNING erros_pin, travado_ate, desativado_em`, [link.id])
  if (r?.desativado_em) negar('PIN errado vezes demais. Este código foi desligado: peça um código novo ao gerente.', 'link')
  if (r?.travado_ate && new Date(r.travado_ate).getTime() > Date.now()) {
    negar('PIN errado 5 vezes. O acesso ficou travado por 15 minutos.', 'pin_travado')
  }
  negar(`PIN errado. Restam ${5 - Number(r?.erros_pin ?? 0)} tentativa(s).`, 'pin')
}
const pinsDoLink = new Map<string, number>()

/** O segredo do link do funcionário nunca é guardado: só o hash. */
export function hashDoLink(segredo: string): string {
  return createHash('sha256').update(segredo).digest('hex')
}

export function uidLimpo(bruto: unknown): string | null {
  const u = String(bruto ?? '').trim().replace(/[^0-9A-Za-z]/g, '')
  return /^[0-9A-Za-z]{4,24}$/.test(u) ? u : null
}

export type SituacaoDaPulseira =
  | { tipo: 'nao_cadastrada'; uid: string }
  | { tipo: 'bloqueada'; uid: string; motivo: string | null }
  | { tipo: 'descartada'; uid: string }
  | { tipo: 'livre'; uid: string; pulseiraId: string }
  | { tipo: 'em_uso'; uid: string; pulseiraId: string; conta: ResumoDaConta }

export async function situacaoDaPulseira(orgId: string, uidBruto: unknown): Promise<SituacaoDaPulseira> {
  const uid = uidLimpo(uidBruto)
  if (!uid) recusa('Leitura inválida. Encoste a pulseira de novo.', 'leitura_invalida')
  const p = await q1<any>(`SELECT * FROM comanda_pulseiras WHERE org_id = $1 AND uid = $2`, [orgId, uid])
  if (!p) return { tipo: 'nao_cadastrada', uid }
  if (p.descartada) return { tipo: 'descartada', uid }
  if (p.bloqueada) return { tipo: 'bloqueada', uid, motivo: p.motivo }
  const v = await q1<any>(
    `SELECT comanda_id FROM comanda_vinculos WHERE pulseira_id = $1 AND fim_em IS NULL`, [p.id])
  if (!v) return { tipo: 'livre', uid, pulseiraId: p.id }
  const conta = await resumoDaComanda(orgId, v.comanda_id)
  if (!conta) return { tipo: 'livre', uid, pulseiraId: p.id }
  return { tipo: 'em_uso', uid, pulseiraId: p.id, conta }
}

/** Fecha todo vínculo ativo da conta (pagou, encerrou o dia, juntou). A pulseira volta a ficar livre. */
export async function soltarPulseiras(cl: PoolClient, c: ContextoDaComanda, comandaId: string, motivo: string) {
  await cl.query(
    `UPDATE comanda_vinculos SET fim_em = now(), fim_por = $2, fim_motivo = $3
      WHERE comanda_id = $1 AND fim_em IS NULL`, [comandaId, c.usuarioId, motivo])
}

/* ------------------------------------------------------------------ o grupo (quem comprou junto) */

/** As outras contas do mesmo pedido de ingresso, abertas ou não, do dia. */
export async function grupoDaConta(orgId: string, conta: { id: string; orderId: string | null }) {
  if (!conta.orderId) return []
  const linhas = await q<any>(
    `${SQL_RESUMO} WHERE c.org_id = $1 AND c.order_id = $2 AND c.id <> $3
       AND c.situacao IN ('aberta','nao_paga','cobrada')
     ORDER BY c.aberta_em`, [orgId, conta.orderId, conta.id])
  return linhas.map(resumoDaLinha)
}

/* ------------------------------------------------------------------ lançamento */

export interface ItemPedido { itemId: string; quantidade: number; pesoGramas?: number | null; pesoBrutoGramas?: number | null }

/** Peso em texto: 452 → "0,452 kg". */
export const pesoTexto = (g: number) => `${(g / 1000).toFixed(3).replace('.', ',')} kg`
/** Valor de um prato ao peso: preço do quilo × gramas ÷ 1000, arredondado no centavo. */
export const valorPorPeso = (precoKgCents: number, gramas: number) => Math.round((precoKgCents * gramas) / 1000)

export interface PedidoDoTablet {
  idLocal: string
  uid?: string | null
  comandaId?: string | null
  itens: ItemPedido[]
  mesa?: string | null
  /** o nome que o atendente digitou antes de passar a pulseira (obrigatório na tela) */
  cliente?: string | null
  observacao?: string | null
  pontoId?: string | null
  feitoEm?: string | null
  semInternet?: boolean
  pin?: string | null
}

export type ResultadoDoPedido =
  | { idLocal: string; ok: true; jaExistia: boolean; lancamentoId: string; comandaId: string;
      totalCents: number; nome: string; pendencia: boolean }
  | { idLocal: string; ok: false; codigo: string; mensagem: string; extra?: Record<string, unknown> }

const ID_LOCAL = /^[0-9A-Za-z_-]{8,80}$/

/**
 * Grava UM pedido vindo do tablet. Idempotente pelo `idLocal`.
 *
 * Com internet, as regras valem na hora (limite, +18, conta fechada → recusa e a tela
 * explica). Sem internet o atendente já entregou a bebida: o pedido é GRAVADO mesmo assim,
 * e o que fugiu da regra vira linha do tempo / pendência pro gerente olhar. Recusar um
 * pedido offline seria o pior dos dois mundos: o produto já saiu e a conta não registra.
 */
/**
 * Abre a conta de uma pulseira que ainda não tem (15/12/2026): cadastra a pulseira se for nova,
 * trava ela (dois aparelhos na mesma pulseira → um abre, o outro acha a conta aberta) e abre a
 * conta "pela pulseira" — sem nome de cliente (fica "Pulseira <número>") e com os dados não
 * confirmados; o caixa completa quando o cliente for pagar.
 */
async function abrirContaDaPulseira(cl: PoolClient, c: ContextoDaComanda, uid: string, p: PedidoDoTablet):
  Promise<{ id: string } | { erro: string; codigo: string }> {
  await cl.query(`INSERT INTO comanda_pulseiras (org_id, uid, criado_por) VALUES ($1,$2,$3) ON CONFLICT (org_id, uid) DO NOTHING`,
    [c.orgId, uid, c.usuarioId])
  const pu = (await cl.query(`SELECT * FROM comanda_pulseiras WHERE org_id = $1 AND uid = $2 FOR UPDATE`, [c.orgId, uid])).rows[0]
  if (pu.descartada) return { erro: 'Esta pulseira foi descartada. Use outra.', codigo: 'descartada' }
  if (pu.bloqueada) return { erro: 'Esta pulseira está bloqueada. Chame o gerente.', codigo: 'bloqueada' }
  // outro aparelho pode ter aberto enquanto este esperava a trava: usa a conta dele
  const ja = (await cl.query(`SELECT comanda_id FROM comanda_vinculos WHERE pulseira_id = $1 AND fim_em IS NULL`, [pu.id])).rows[0]
  if (ja) return { id: ja.comanda_id }
  const config = await configDaComanda(c.orgId)
  const nome = texto(p.cliente, 60) || `Pulseira ${uid}`
  const nova = (await cl.query(
    `INSERT INTO comandas (org_id, nome, responsavel_nome, origem, dados_confirmados, limite_cents, menor_de_idade,
                           aberta_por, aberta_no_ponto)
     VALUES ($1,$2,$2,'atendimento',false,$3,false,$4,(SELECT id FROM comanda_pontos WHERE org_id = $1 AND id::text = $5))
     RETURNING id, numero`,
    [c.orgId, nome, config.limitePadraoCents, c.usuarioId, String(p.pontoId ?? '')])).rows[0]
  await cl.query(`INSERT INTO comanda_vinculos (org_id, comanda_id, pulseira_id, inicio_por) VALUES ($1,$2,$3,$4)`,
    [c.orgId, nova.id, pu.id, c.usuarioId])
  await registrar(cl, c, {
    comandaId: nova.id, acao: 'abrir',
    descricao: `Conta ${nova.numero} aberta sozinha no primeiro pedido da pulseira ${uid}` + (p.semInternet ? ' (feito sem internet)' : ''),
    detalhes: { uid, origem: 'atendimento', automatica: true, limiteCents: config.limitePadraoCents },
  })
  return { id: nova.id }
}

export async function gravarPedido(
  c: ContextoDaComanda, p: PedidoDoTablet,
  /** só o servidor passa (nunca vem do aparelho): preços já PAGOS no QR do Pix; valem no lugar do cardápio */
  precosPagos?: Record<string, number>,
): Promise<ResultadoDoPedido> {
  const idLocal = String(p.idLocal ?? '')
  const falha = (codigo: string, mensagem: string, extra?: Record<string, unknown>): ResultadoDoPedido =>
    ({ idLocal, ok: false, codigo, mensagem, extra })
  if (!ID_LOCAL.test(idLocal)) return falha('pedido_invalido', 'Pedido sem identificação. Refaça o pedido.')

  // já gravado? devolve o mesmo (é o reenvio de um tablet que perdeu a resposta)
  const ja = await q1<any>(
    `SELECT l.id, l.comanda_id, l.chegou_depois_de_fechada, c.nome
       FROM comanda_lancamentos l JOIN comandas c ON c.id = l.comanda_id
      WHERE l.id_local = $1 AND l.org_id = $2`, [idLocal, c.orgId])
  if (ja) {
    const r = await resumoDaComanda(c.orgId, ja.comanda_id)
    return { idLocal, ok: true, jaExistia: true, lancamentoId: ja.id, comandaId: ja.comanda_id,
      totalCents: r?.totalCents ?? 0, nome: ja.nome, pendencia: ja.chegou_depois_de_fechada }
  }

  const itensPedidos = (Array.isArray(p.itens) ? p.itens : [])
    .map((i) => {
      const g = Math.trunc(Number((i as any)?.pesoGramas))
      // peso bruto (064): o que a balança mostrou, com o prato. Só pra conferir no painel; o valor sai do líquido.
      const bruto = Math.trunc(Number((i as any)?.pesoBrutoGramas))
      return { itemId: String(i?.itemId ?? ''), quantidade: Math.trunc(Number(i?.quantidade)), pesoGramas: g > 0 ? g : null,
        pesoBrutoGramas: g > 0 && bruto >= g && bruto <= 55000 ? bruto : null }
    })
    .filter((i) => i.itemId && i.quantidade > 0)
  if (!itensPedidos.length) return falha('sem_itens', 'O pedido está vazio. Escolha pelo menos um item.')
  // id que não é uuid daria erro 500 no banco e travaria a fila inteira do tablet
  if (itensPedidos.some((i) => !EH_UUID.test(i.itemId))) return falha('item_sumiu', 'Um item do pedido não existe mais no cardápio. Refaça o pedido.')
  if (p.comandaId && !EH_UUID.test(String(p.comandaId))) return falha('sem_conta', 'Conta inválida. Encoste a pulseira de novo.')
  if (itensPedidos.some((i) => i.quantidade > 999)) return falha('quantidade', 'Quantidade alta demais num item.')
  if (itensPedidos.some((i) => i.pesoGramas && i.pesoGramas > 50000)) return falha('peso', 'Peso alto demais (máximo 50 kg).')

  const feitoEm = paraDataValida(p.feitoEm) ?? new Date()
  // "Sem internet": o tablet não tinha como pedir o PIN do gerente nem saber que a conta fechou.
  // `semInternet` = o RELÓGIO DO SERVIDOR confirma (o último sinal deste aparelho, `estado.get` a
  // cada 6 s, parou há mais de 30 s, e o aparelho é deste usuário) — só serve para a marca
  // "feito sem internet". Confirmado ou não, o sinal é do tablet e dá para forjar (é só ficar
  // 30 s quieto), então ele NUNCA libera nada sozinho: ver `dizSemInternet` abaixo.
  const sinal = c.aparelho ? aparelhos.get(c.aparelho) : undefined
  const semInternet = !!p.semInternet && !!sinal && sinal.orgId === c.orgId && sinal.usuarioId === c.usuarioId
    && Date.now() - sinal.visto > 30_000
  // O tablet diz que estava sem internet. Recusar faria o pedido sumir — o produto já foi
  // entregue. Então, se quebrar uma regra (fechada, +18, limite, esgotado) sem PIN, ele entra
  // mas vai para as pendências: o gerente confere e decide cobrar ou cancelar.
  // Ninguém passa da regra sem um gerente olhar.
  const dizSemInternet = !!p.semInternet
  const paraConferir: string[] = []

  try {
    return await tx(async (cl) => {
      // a conta: pelo id que o tablet guardou, ou pela pulseira
      let comandaId: string | null = null
      // velocidade (19/12/2026): a mesma consulta já diz se a conta foi juntada a outra; só então
      // `contaFinal` precisa seguir a corrente (era uma ida ao banco a mais em todo pedido)
      let juntada = false
      const uid = p.uid ? uidLimpo(p.uid) : null
      if (p.comandaId) {
        const r = (await cl.query(
          `SELECT id, (situacao = 'juntada' AND juntada_em IS NOT NULL) AS juntada,
                  (SELECT max(v.fim_em) FROM comanda_pulseiras pu JOIN comanda_vinculos v ON v.pulseira_id = pu.id
                    WHERE pu.org_id = $1 AND pu.uid = $3 AND pu.bloqueada AND v.fim_motivo = 'perdida') AS perdido_em
             FROM comandas WHERE org_id = $1 AND id = $2`, [c.orgId, p.comandaId, uid])).rows[0]
        comandaId = r?.id ?? null
        juntada = !!r?.juntada
        // cartão dado como perdido (segunda via, 25/12/2026): o aparelho ainda tinha a conta guardada na
        // cópia dele. Com internet, recusa. Sem internet o produto já saiu: entra para o gerente conferir,
        // a não ser que o pedido seja de ANTES da perda (aí é do próprio dono da conta).
        if (r?.perdido_em && !dizSemInternet) {
          return falha('bloqueada', 'Este cartão foi dado como PERDIDO e está bloqueado. Recolha o cartão e chame o caixa.')
        }
        if (r?.perdido_em && feitoEm > new Date(r.perdido_em)) paraConferir.push('cartão dado como perdido')
      }
      if (!comandaId && uid) {
        const r = (await cl.query(
          `SELECT v.comanda_id, (co.situacao = 'juntada' AND co.juntada_em IS NOT NULL) AS juntada
             FROM comanda_vinculos v JOIN comanda_pulseiras pu ON pu.id = v.pulseira_id
             JOIN comandas co ON co.id = v.comanda_id
            WHERE pu.org_id = $1 AND pu.uid = $2 AND v.fim_em IS NULL`, [c.orgId, uid])).rows[0]
        comandaId = r?.comanda_id ?? null
        juntada = !!r?.juntada
      }
      if (!comandaId && uid && !dizSemInternet) {
        // 19/12/2026 (dono): só lança em cartão ligado a uma pessoa (Abrir conta → Entregar cartão).
        // Cartão livre não abre conta sozinho mais (era assim desde 15/12).
        return falha('sem_conta', 'Este cartão não está ligado a ninguém. Entregue o cartão primeiro: Abrir conta → Entregar cartão.')
      }
      if (!comandaId && uid) {
        // Pedido que ficou na fila SEM INTERNET num cartão que o tablet não conhecia: a venda já
        // aconteceu no balcão, então a conta abre aqui (como antes) e vai pra conferência.
        paraConferir.push('cartão não estava ligado a ninguém (pedido feito sem internet)')
        const aberta = await abrirContaDaPulseira(cl, c, uid, p)
        if ('erro' in aberta) return falha(aberta.codigo, aberta.erro)
        comandaId = aberta.id
      }
      if (!comandaId) return falha('sem_conta', 'Esta pulseira não tem conta aberta. Encoste a pulseira de novo.')
      if (juntada) comandaId = await contaFinal(cl, c.orgId, comandaId)

      // trava a conta: dois tablets lançando pro mesmo cliente somam certo, um depois do outro
      let conta = (await cl.query(`SELECT * FROM comandas WHERE id = $1 FOR UPDATE`, [comandaId])).rows[0]
      // juntada a outra entre a busca e a trava (auditoria 19/12): segue pra conta que recebeu os itens
      if (conta.situacao === 'juntada' && conta.juntada_em) {
        comandaId = await contaFinal(cl, c.orgId, comandaId)
        conta = (await cl.query(`SELECT * FROM comandas WHERE id = $1 FOR UPDATE`, [comandaId])).rows[0]
      }
      const fechada = conta.situacao !== 'aberta'
      if (fechada && dizSemInternet) paraConferir.push('a conta já estava fechada')
      else if (fechada) {
        return falha('conta_fechada', `Esta conta já foi fechada${conta.fechada_em ? ' às ' + horaCurta(conta.fechada_em) : ''}. Não aceita pedido novo.`)
      }

      // 26/12/2026 (cobrança em dobro na Balança, 25/12): o MESMO prato (mesmo produto e o mesmo peso,
      // grama por grama) chegando de novo na mesma conta em até 30 s é toque repetido no tablet, com
      // outro idLocal — não é outro prato. Devolve o lançamento que já entrou, sem gravar de novo.
      // A conta está travada (FOR UPDATE acima): dois envios ao mesmo tempo caem aqui um depois do outro.
      if (itensPedidos.some((i) => i.pesoGramas)) {
        const assinatura = (xs: { itemId: string; quantidade: number; pesoGramas: number | null }[]) =>
          xs.map((i) => `${i.itemId}:${i.pesoGramas ?? 0}:${i.pesoGramas ? 1 : i.quantidade}`).sort().join('|')
        const alvo = assinatura(itensPedidos)
        const recentes = (await cl.query(
          `SELECT l.id, json_agg(json_build_object('itemId', i.item_id::text, 'quantidade', i.quantidade, 'pesoGramas', i.peso_gramas)) AS itens
             FROM comanda_lancamentos l JOIN comanda_lancamento_itens i ON i.lancamento_id = l.id
            WHERE l.comanda_id = $1 AND l.recebido_em > now() - interval '30 seconds'
            GROUP BY l.id HAVING bool_and(NOT i.cancelado)`, [comandaId])).rows
        const igual = recentes.find((r: any) => assinatura(r.itens) === alvo)
        if (igual) {
          console.warn('[comandas] prato repetido em segundos: não lançado de novo', idLocal, igual.id)
          const r = await resumoDaComanda(c.orgId, comandaId, cl)
          return { idLocal, ok: true, jaExistia: true, lancamentoId: igual.id, comandaId,
            totalCents: r?.totalCents ?? 0, nome: conta.nome, pendencia: false }
        }
      }

      // o cardápio de agora (preço do servidor, sempre)
      const ids = [...new Set(itensPedidos.map((i) => i.itemId))]
      const cardapio = (await cl.query(
        `SELECT id, nome, preco_cents, maior_18, esgotado, ativo, por_peso FROM comanda_itens WHERE org_id = $1 AND id = ANY($2::uuid[])`,
        [c.orgId, ids])).rows
      if (precosPagos) for (const r of cardapio) if (precosPagos[r.id] != null) { r.preco_cents = precosPagos[r.id]; r.ativo = true }
      const porId = new Map(cardapio.map((r: any) => [r.id, r]))
      const faltando = ids.filter((id) => !porId.has(id))
      if (faltando.length) return falha('item_sumiu', 'Um item do pedido não existe mais no cardápio. Refaça o pedido.')
      // item ao peso: sem o peso não tem como cobrar (o tablet antigo não manda) → recusa clara
      const semPeso = itensPedidos.filter((i) => porId.get(i.itemId).por_peso && !i.pesoGramas)
      if (semPeso.length) return falha('peso', `Falta o peso de ${porId.get(semPeso[0].itemId).nome}. Atualize o app e digite o peso.`)
      // valor e nome de cada linha: ao peso vira 1 prato com o valor calculado aqui (preço do servidor)
      const linha = (i: { itemId: string; quantidade: number; pesoGramas: number | null; pesoBrutoGramas?: number | null }) => {
        const it = porId.get(i.itemId)
        if (!it.por_peso) return { precoCents: Number(it.preco_cents), quantidade: i.quantidade, nome: it.nome, pesoGramas: null, pesoBrutoGramas: null }
        return { precoCents: valorPorPeso(Number(it.preco_cents), i.pesoGramas!), quantidade: 1,
          nome: `${it.nome} (${pesoTexto(i.pesoGramas!)})`, pesoGramas: i.pesoGramas, pesoBrutoGramas: i.pesoBrutoGramas ?? null }
      }

      let gerenteQueLiberou: { id: string; nome: string } | null = null
      const precisaLiberar = async (motivo: string, codigo: string, extra: Record<string, unknown> = {}) => {
        gerenteQueLiberou = gerenteQueLiberou ?? await liberacaoDoGerente(c, p.pin)
        if (!gerenteQueLiberou && dizSemInternet) { paraConferir.push(motivo); return true }
        if (!gerenteQueLiberou) throw new RecusaDoPedido(codigo, motivo, extra)
        return true
      }

      const avisos: string[] = []
      // "esgotado" saiu do sistema (20/12, dono: "não precisa colocar isso de esgotado"): só o produto desligado barra
      const indisponivel = cardapio.filter((r: any) => !r.ativo)
      if (indisponivel.length && dizSemInternet) paraConferir.push(`${indisponivel.map((r: any) => r.nome).join(', ')} estava desligado`)
      else if (indisponivel.length) {
        return falha('esgotado', `${indisponivel.map((r: any) => r.nome).join(', ')} saiu do cardápio.`)
      }
      if (conta.menor_de_idade && cardapio.some((r: any) => r.maior_18)) {
        const nomes = cardapio.filter((r: any) => r.maior_18).map((r: any) => r.nome).join(', ')
        await precisaLiberar(`Pulseira de menor de idade: ${nomes} é proibido para menores.`, 'menor_de_idade')
        avisos.push(`item +18 (${nomes}) em pulseira de menor`)
      }

      const novoCents = itensPedidos.reduce((s, i) => { const l = linha(i); return s + l.precoCents * l.quantidade }, 0)
      // o total de antes e o local de venda numa ida só ao banco (a conta já está travada acima)
      const pontoPedido = typeof p.pontoId === 'string' && EH_UUID.test(p.pontoId) ? p.pontoId : null
      const base = (await cl.query(
        `SELECT ${SQL_TOTAL_ITENS} AS itens,
                (SELECT pt.id FROM comanda_pontos pt WHERE pt.org_id = $2 AND pt.id = $3::uuid AND pt.ativo) AS ponto
           FROM comandas c WHERE c.id = $1`, [comandaId, c.orgId, pontoPedido])).rows[0]
      const itensAntes = Number(base.itens)
      const descontoDaConta = Number(conta.desconto_cents ?? 0)
      const atual = Math.max(itensAntes - descontoDaConta, 0)
      const limite = Number(conta.limite_cents)
      if (limite > 0 && atual + novoCents > limite) {
        await precisaLiberar(
          `Passa do limite da conta (${reaisTexto(limite)}). Já gastou ${reaisTexto(atual)}; com este pedido vai a ${reaisTexto(atual + novoCents)}.`,
          'limite', { atualCents: atual, novoCents, limiteCents: limite })
        avisos.push(`passou do limite de ${reaisTexto(limite)}`)
      }

      // local obrigatório com internet; sem internet o pedido entra mesmo assim (o produto já saiu)
      const pontoId: string | null = base.ponto ?? null
      if (!pontoId && !p.semInternet) {
        return pontoPedido
          ? falha('ponto_obrigatorio', 'Este local de venda foi desativado. Escolha outro local no Menu.')
          : falha('ponto_obrigatorio', 'Escolha o local de venda deste tablet antes de lançar.')
      }
      // funcionário preso a local(is) (056): pedido fora dos locais dele é recusado. "Sem internet" não
      // libera: o produto já saiu, então entra, mas PENDENTE para o gerente conferir (nunca passa calado)
      if (c.pontos?.length && (!pontoId || !c.pontos.includes(pontoId))) {
        if (!p.semInternet) return falha('ponto_nao_permitido', 'Você não atende neste local. Peça ao dono para mudar o seu local.')
        paraConferir.push('lançado fora do local deste funcionário')
      }
      const pendente = fechada || paraConferir.length > 0

      const lanc = (await cl.query(
        `INSERT INTO comanda_lancamentos (org_id, comanda_id, id_local, pulseira_uid, ponto_id, atendente_id, aparelho,
                                          mesa, observacao, feito_em, feito_sem_internet, chegou_depois_de_fechada, limite_liberado_por, cliente_nome, link_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [c.orgId, comandaId, idLocal, uid, pontoId, c.usuarioId, c.aparelho,
          texto(p.mesa, 40), texto(p.observacao, 200), feitoEm, dizSemInternet, pendente,
          (gerenteQueLiberou as any)?.id ?? null, texto(p.cliente, 60), c.linkId ?? null])).rows[0]

      // todos os itens numa ida só ao banco (antes era uma por item), na ordem do pedido
      const linhas = itensPedidos.map((i) => ({ id: porId.get(i.itemId).id as string, ...linha(i) }))
      await cl.query(
        `INSERT INTO comanda_lancamento_itens (org_id, lancamento_id, comanda_id, item_id, nome, preco_cents, quantidade, peso_gramas, peso_bruto_gramas)
         SELECT $1, $2, $3, u.item_id, u.nome, u.preco, u.qtd, u.peso, u.bruto
           FROM unnest($4::uuid[], $5::text[], $6::bigint[], $7::int[], $8::int[], $9::int[]) WITH ORDINALITY AS u(item_id, nome, preco, qtd, peso, bruto, ordem)
          ORDER BY u.ordem`,
        [c.orgId, lanc.id, comandaId, linhas.map((l) => l.id), linhas.map((l) => l.nome), linhas.map((l) => l.precoCents),
          linhas.map((l) => l.quantidade), linhas.map((l) => l.pesoGramas), linhas.map((l) => l.pesoBrutoGramas)])

      const resumoItens = itensPedidos.map((i) => { const l = linha(i); return `${l.quantidade}× ${l.nome}` }).join(', ')
      await registrar(cl, c, {
        comandaId,
        acao: pendente ? 'pedido_apos_fechar' : 'pedido',
        descricao: `Pedido ${reaisTexto(novoCents)}: ${resumoItens}`
          + (semInternet ? ' (feito sem internet)' : dizSemInternet ? ' (tablet disse que estava sem internet)' : '')
          + (fechada ? ' — CHEGOU DEPOIS DE A CONTA FECHAR' : '')
          + (paraConferir.length ? ` — PARA O GERENTE CONFERIR: ${paraConferir.join('; ')}` : '')
          + ((gerenteQueLiberou as any) ? ` — liberado por ${(gerenteQueLiberou as any).nome}` : '')
          + (avisos.length ? ` — atenção: ${avisos.join('; ')}` : ''),
        detalhes: { lancamentoId: lanc.id, idLocal, mesa: p.mesa ?? null, cliente: p.cliente ?? null, feitoEm, semInternet, avisos },
      })

      // total novo = o de antes + o que entrou agora (itens novos sem desconto); a conta está travada
      const total = Math.max(itensAntes + novoCents - descontoDaConta, 0)
      return { idLocal, ok: true as const, jaExistia: false, lancamentoId: lanc.id, comandaId,
        totalCents: total, nome: conta.nome, pendencia: pendente }
    })
  } catch (e: any) {
    if (e instanceof RecusaDoPedido) return falha(e.codigo, e.message, e.extra)
    // dois envios do MESMO pedido ao mesmo tempo: o segundo bate no UNIQUE e devolve o primeiro
    if (e?.code === '23505' && String(e?.constraint ?? '').includes('id_local')) return gravarPedido(c, p, precosPagos)
    throw e
  }
}

class RecusaDoPedido extends Error {
  constructor(public codigo: string, mensagem: string, public extra: Record<string, unknown> = {}) { super(mensagem) }
}

const EH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i


/* ------------------------------------------------------------------ aparelhos (quem está sem internet) */

/**
 * Cada tablet avisa a cada sincronia quantos pedidos tem na fila. Fica em memória do
 * processo: é um aviso operacional ("o tablet do João tem 3 pedidos sem enviar"), não
 * dado de dinheiro — se o servidor reiniciar, o próximo sinal de cada tablet repõe.
 */
const aparelhos = new Map<string, { aparelho: string; orgId: string; usuarioId: string; nome: string; pendentes: number; visto: number }>()

export function sinalDoAparelho(c: ContextoDaComanda, pendentes: number) {
  if (!c.aparelho) return
  aparelhos.set(c.aparelho, { aparelho: c.aparelho, orgId: c.orgId, usuarioId: c.usuarioId, nome: c.nome,
    pendentes: Math.max(0, Math.trunc(pendentes) || 0), visto: Date.now() })
}

export function aparelhosDaOrg(orgId: string) {
  const agora = Date.now()
  return [...aparelhos.values()]
    .filter((a) => a.orgId === orgId && agora - a.visto < 12 * 3600_000)
    .map((a) => ({ ...a, semSinalHaMin: Math.floor((agora - a.visto) / 60_000) }))
    .sort((a, b) => b.visto - a.visto)
}

/** Tablets que podem estar segurando pedido: têm fila, ou sumiram há mais de 2 min. */
export function aparelhosComRisco(orgId: string) {
  return aparelhosDaOrg(orgId).filter((a) => a.pendentes > 0 || a.semSinalHaMin >= 2)
}

/* ------------------------------------------------------------------ miudezas */

export function texto(v: unknown, max: number): string | null {
  const t = String(v ?? '').trim()
  return t ? t.slice(0, max) : null
}

export function paraDataValida(v: unknown): Date | null {
  if (!v) return null
  const d = new Date(String(v))
  if (Number.isNaN(d.getTime())) return null
  // relógio de tablet muito errado: fica a hora do servidor
  if (Math.abs(Date.now() - d.getTime()) > 3 * 86_400_000) return null
  return d
}

export function reaisTexto(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ')
}

export function horaCurta(d: Date | string): string {
  return new Date(d).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' })
}

export function telefoneLimpo(v: unknown): string | null {
  let t = String(v ?? '').replace(/\D/g, '')
  if (t.startsWith('55') && t.length >= 12) t = t.slice(2)
  return t.length === 10 || t.length === 11 ? t : null
}

export function documentoLimpo(v: unknown): string | null {
  const t = String(v ?? '').replace(/\D/g, '')
  return t.length === 11 ? t : null
}

/** CPF com os dígitos verificadores certos (não aceita 111.111.111-11 e afins). */
export function cpfValido(v: unknown): string | null {
  const t = documentoLimpo(v)
  if (!t || /^(\d)\1{10}$/.test(t)) return null
  const dv = (n: number) => {
    let soma = 0
    for (let i = 0; i < n; i++) soma += Number(t[i]) * (n + 1 - i)
    const r = (soma * 10) % 11
    return r === 10 ? 0 : r
  }
  return dv(9) === Number(t[9]) && dv(10) === Number(t[10]) ? t : null
}

/** "25/03/1990", "25031990" ou "1990-03-25" → "1990-03-25". Data que não existe, no futuro ou com mais de 120 anos → null. */
export function nascimentoLimpo(v: unknown): string | null {
  const s = String(v ?? '').trim()
  let d: number, m: number, a: number
  let x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (x) { a = +x[1]!; m = +x[2]!; d = +x[3]! } else {
    x = /^(\d{2})\/?(\d{2})\/?(\d{4})$/.exec(s)
    if (!x) return null
    d = +x[1]!; m = +x[2]!; a = +x[3]!
  }
  const data = new Date(Date.UTC(a, m - 1, d))
  if (data.getUTCFullYear() !== a || data.getUTCMonth() !== m - 1 || data.getUTCDate() !== d) return null
  const iso = data.toISOString().slice(0, 10)
  const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
  if (iso > hoje || a < Number(hoje.slice(0, 4)) - 120) return null
  return iso
}

/** Idade em anos completos na data `hoje` (AAAA-MM-DD, padrão: hoje no fuso do parque). */
export function idadeEm(nascimentoIso: string, hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })): number {
  const [a, m, d] = nascimentoIso.split('-').map(Number)
  const [ha, hm, hd] = hoje.split('-').map(Number)
  return ha! - a! - (hm! < m! || (hm === m && hd! < d!) ? 1 : 0)
}

/** O dia "de hoje" no fuso do parque, e o começo/fim dele em timestamptz. */
export function intervaloDoDia(dia?: unknown): { dia: string; inicio: string; fim: string } {
  const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
  const d = typeof dia === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dia) ? dia : hoje
  // Bahia é UTC−3 o ano todo (sem horário de verão)
  return { dia: d, inicio: `${d}T00:00:00-03:00`, fim: `${d}T23:59:59.999-03:00` }
}

/* ---- presença das maquininhas (19/12/2026, dono: "identificar todas as maquininhas, os locais")
 * Cada chamada da maquininha traz o local escolhido nela e as versões (telas e APK). Fica na
 * memória do servidor (some se o servidor reinicia; volta na próxima chamada, ≤ 1 min com o app
 * aberto). O painel junta isso com a lista de maquininhas. Nada disso decide permissão. */
export type PresencaDaMaquininha = { pontoId: string; telas: string; apk: string; em: number }
const presencas = new Map<string, PresencaDaMaquininha>()
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function anotarPresencaDaMaquininha(id: string, p: { pontoId: string; telas: string; apk: string }) {
  const antes = presencas.get(id)
  presencas.set(id, {
    pontoId: UUID.test(p.pontoId) ? p.pontoId : antes?.pontoId ?? '',
    telas: /^[\w.-]{1,40}$/.test(p.telas) ? p.telas : antes?.telas ?? '',
    apk: /^[\w.-]{1,20}$/.test(p.apk) ? p.apk : antes?.apk ?? '',
    em: Date.now(),
  })
}
export function presencaDaMaquininha(id: string): PresencaDaMaquininha | null {
  return presencas.get(id) ?? null
}
