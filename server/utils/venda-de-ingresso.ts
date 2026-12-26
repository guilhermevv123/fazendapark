/**
 * Venda de ingresso NA MAQUININHA, em três passos que servem aos dois caminhos do dinheiro:
 *  - dinheiro e cartão: `/api/comandas/vender-ingresso` vende e entrega na mesma chamada;
 *  - Pix (25/12/2026, dono: "coloca também"): `pix-maquininha.ts` confere a venda inteira ANTES do QR
 *    Code (`conferirVendaDeIngresso`), e só vende quando o Asaas confirma (`venderIngressoPago`). Pode
 *    ser a varredura de minuto, sem maquininha na linha: por isso nada aqui depende da requisição.
 *
 * A venda é a do BALCÃO do painel (`venderNoBalcao`): mesmas travas, ingresso no mesmo commit.
 */
import { q, q1 } from './db'
import { cpfValido } from './documento'
import { montarQr } from './ingresso'
import { codigoDeDevolucao } from './codigo-devolucao'
import { autorDaRequisicao, registrarAuditoria } from './auditoria'
import { configDaComanda, recusa, telefoneLimpo, texto, type ContextoDaComanda } from './comandas'
import { reciboDoPedido, venderNoBalcao, type OpcoesDaVenda } from '../api/admin/evento/[id]/pdv/venda.post'
import { validarNaPorta } from '../api/checkin.post'

export interface CorpoDaVendaDeIngresso {
  eventoId?: string
  itens?: unknown
  forma?: string
  recebidoCents?: number | null
  chave?: string | null
  comprador?: { nome?: string | null; documento?: string | null; telefone?: string | null } | null
  entrarAgora?: boolean
}
/** o que a linha do QR guarda (`comanda_pix.pedido`); `pedidoId` entra quando a venda é gravada */
export interface PixDeIngresso { tipo: 'ingresso'; idLocal: string; corpo: CorpoDaVendaDeIngresso; pedidoId?: string }

/** a varredura não tem requisição: um evento só com quem vendeu, para a auditoria e o "vendido por" */
const semRequisicao = () => ({ context: {}, node: { req: { headers: {}, socket: {} } } }) as any

const nomeDe = (c: ContextoDaComanda) => c.maquininhaId ? `Maquininha ${c.nome}` : c.nome
const nomeDoPontoDe = (c: ContextoDaComanda) => (c.maquininhaId ? `Maquininha ${c.nome}` : `Comandas ${c.nome}`).slice(0, 60)

function dadosDoComprador(b: CorpoDaVendaDeIngresso) {
  const documento = String(b.comprador?.documento ?? '').replace(/\D/g, '') || null
  if (documento && !cpfValido(documento)) recusa('CPF inválido. Confira os números.', 'cpf')
  const fone = String(b.comprador?.telefone ?? '').trim() ? telefoneLimpo(b.comprador?.telefone) : null
  if (b.comprador?.telefone && !fone) recusa('WhatsApp inválido. Digite com DDD.', 'telefone')
  return { documento, fone, nome: texto(b.comprador?.nome, 120) || null }
}

/** vende (ou, com `soConferir`, passa por todas as travas e desfaz). Repetir a mesma `chave` devolve a mesma venda. */
export async function venderIngressoNaMaquininha(event: any, c: ContextoDaComanda, b: CorpoDaVendaDeIngresso, extra: OpcoesDaVenda & { observacao?: string } = {}) {
  const { documento, fone, nome } = dadosDoComprador(b)

  // o evento tem que ser desta organização (a venda do painel confia no porteiro de /api/admin)
  const ev = await q1<{ id: string }>(
    `SELECT id FROM events WHERE id::text = $1 AND org_id = $2 AND excluido_em IS NULL`,
    [String(b.eventoId ?? ''), c.orgId])
  if (!ev) recusa('Evento não encontrado. Volte e escolha de novo.', 'evento')

  // quem vende, para a auditoria e o "vendido por" do pedido
  ;(event.context as any).sessao = { usuarioId: c.usuarioId, orgId: c.orgId, email: c.email ?? null, nome: nomeDe(c) }

  // ------------------------------------------------ o ponto desta maquininha
  const nomeDoPonto = nomeDoPontoDe(c)
  const ponto = await q1<{ id: string }>(
    `INSERT INTO pos_terminals (org_id, event_id, name, location, kind, created_by)
     VALUES ($1,$2,$3,'Maquininha','bilheteria',$4)
     ON CONFLICT ON CONSTRAINT nome_do_ponto_unico DO UPDATE SET name = EXCLUDED.name
     RETURNING id`, [c.orgId, ev!.id, nomeDoPonto, c.usuarioId])

  // ------------------------------------------- o caixa aberto desse ponto
  const acharTurno = () => q1<{ id: string }>(
    `SELECT id FROM pos_shifts WHERE terminal_id = $1 AND status = 'aberto'`, [ponto!.id])
  let turno = await acharTurno()
  if (!turno) {
    const novo = await q1<{ id: string }>(
      `INSERT INTO pos_shifts (org_id, event_id, terminal_id, operator_id, opening_float_cents)
       VALUES ($1,$2,$3,$4,0)
       ON CONFLICT DO NOTHING
       RETURNING id`, [c.orgId, ev!.id, ponto!.id, c.usuarioId])
    if (novo) {
      await registrarAuditoria({
        autor: autorDaRequisicao(event), entidade: 'turno', entidadeId: novo.id, acao: 'aberto',
        depois: { ponto: nomeDoPonto, fundoCents: 0, por: nomeDe(c), sozinho: true },
      })
    }
    turno = novo ?? await acharTurno()
  }
  if (!turno) recusa('Não deu para abrir o caixa desta maquininha. Tente de novo.', 'caixa')

  const { observacao, ...opcoes } = extra
  return await venderNoBalcao(event, ev!.id, {
    turnoId: turno!.id,
    itens: b.itens,
    forma: b.forma,
    recebidoCents: b.recebidoCents ?? null,
    comprador: nome || documento || fone ? { nome, documento, telefone: fone } : null,
    chave: b.chave ?? null,
    observacao: observacao ?? null,
  }, { acrescimoPresencialCents: (await configDaComanda(c.orgId)).acrescimoPresencialCents, documentoVistoNaHora: true, ...opcoes }) as any
}

/**
 * O recibo pronto para a tela: QR e código de devolução de cada ingresso, a entrada (se `entrarAgora`)
 * e o link no WhatsApp. Pode ser chamado de novo na mesma venda: o que já entrou não é lido outra vez.
 */
export async function entregarIngressos(c: ContextoDaComanda, eventoId: string, recibo: any, b: CorpoDaVendaDeIngresso) {
  const { fone, nome } = dadosDoComprador(b)
  const ingressos: any[] = (recibo.ingressos ?? []).map((t: any) => ({ ...t, qr: montarQr(t.codigo, eventoId), entrou: false, pessoas: 1, devolucao: codigoDeDevolucao(t.id), comboSeq: null, comboPessoas: null }))
  // combo: N ingressos, UM código de devolução (o da pessoa 1) — ele devolve inteiro
  for (const k of await q<{ id: string; combo_seq: number; combo_size: number }>(
    `SELECT id, combo_seq, combo_size FROM tickets WHERE order_id = $1 AND combo_group IS NOT NULL`, [recibo.pedidoId])) {
    const t = ingressos.find((x) => x.id === k.id)
    if (t) { t.comboSeq = Number(k.combo_seq); t.comboPessoas = Number(k.combo_size) }
  }
  if (b.entrarAgora === true) {
    const gate = texto(`Maquininha ${c.aparelho ?? ''}`.trim(), 40) ?? 'Maquininha'
    // toque duplo devolve a MESMA venda: o que já entrou na 1ª vez não é lido de novo
    const estado = new Map((await q<{ id: string; usado: boolean; passaporte: boolean }>(
      `SELECT t.id, t.status = 'usado' AS usado, COALESCE(s.sessions_covered, 1) > 1 AS passaporte
         FROM tickets t JOIN sectors s ON s.id = t.sector_id WHERE t.order_id = $1`, [recibo.pedidoId])).map((x) => [x.id, x]))
    // 4 por vez: o banco fica longe do servidor (124 ms por consulta) e um por um dava 1,5 s por
    // ingresso; uma venda grande estourava o tempo de espera da maquininha
    const darEntrada = async (t: any) => {
      // passaporte de vários dias entra hoje e AINDA precisa do QR pros outros dias
      t.voltaOutroDia = !!estado.get(t.id)?.passaporte
      if (estado.get(t.id)?.usado) { t.entrou = true; return }
      try {
        const r: any = await validarNaPorta({ qr: t.qr, eventId: eventoId, gate }, { sessao: { usuarioId: c.usuarioId, orgId: c.orgId } })
        t.entrou = r?.ok === true || r?.resultado === 'ja_usado'
        t.pessoas = Number(r?.pessoas ?? 1)
      } catch (e) {
        // a venda já está paga e gravada: sem a entrada, este ingresso sai com o QR no papel
        console.error('[vender-ingresso] entrada na venda falhou', (e as any)?.message ?? e)
      }
    }
    const fila = [...ingressos]
    await Promise.all(Array.from({ length: 4 }, async () => { while (fila.length) await darEntrada(fila.shift()) }))
  }

  // com telefone: o link do ingresso no WhatsApp, a mesma fila do pagamento online. Se todos já
  // entraram não há QR pra mandar: o telefone fica guardado com a venda, sem mensagem.
  if (fone) {
    const todosEntraram = ingressos.length > 0 && ingressos.every((t) => t.entrou)
    await q(
      `INSERT INTO whatsapp_sends (org_id, event_id, order_id, origin, to_phone, to_name, status, last_error)
       VALUES ($1,$2,$3,'automatico',$4,$5,$6,$7)
       ON CONFLICT DO NOTHING`, [c.orgId, eventoId, recibo.pedidoId, `55${fone}`, nome,
      todosEntraram ? 'desligado' : 'na_fila', todosEntraram ? 'entrada liberada na venda: só o telefone guardado' : null])
  }

  return { ...recibo, ingressos }
}

/* ------------------------------------------------------------------ Pix com QR Code */

/** antes do QR: passa pela venda inteira (preço, estoque, dia, meia) e desfaz. Devolve o total. */
export async function conferirVendaDeIngresso(c: ContextoDaComanda, b: CorpoDaVendaDeIngresso): Promise<number> {
  const r = await venderIngressoNaMaquininha(semRequisicao(), c, { ...b, forma: 'pix', recebidoCents: null }, { soConferir: true })
  if (r.pedidoId) recusa('Esta venda já foi registrada. Volte ao começo para fazer outra.', 'ja_vendida')
  return r.totalCents
}

/** o Asaas confirmou: grava a venda. `pagaPorOutro` = ela já tinha sido paga de outro jeito. */
export async function venderIngressoPago(c: ContextoDaComanda, p: PixDeIngresso, valorCents: number, pagamentoId: string, linhaId: string) {
  const r = await venderIngressoNaMaquininha(semRequisicao(), c, { ...p.corpo, forma: 'pix', recebidoCents: null },
    { totalEsperadoCents: valorCents, observacao: `Pago pelo QR Code do Pix (${pagamentoId})` })
  const pagaPorOutro = !!r.repetida && (r.forma !== 'pix' || !!(await q1(
    `SELECT 1 FROM comanda_pix WHERE org_id = $1 AND id_local = $2 AND id <> $3 AND situacao = 'pago'`, [c.orgId, p.idLocal, linhaId])))
  return { pedidoId: r.pedidoId as string, pagaPorOutro }
}

/** o recibo da venda paga pelo QR, com a entrada dada (repetir é seguro) */
export async function reciboDoIngressoPago(c: ContextoDaComanda, p: PixDeIngresso) {
  return entregarIngressos(c, String(p.corpo.eventoId), await reciboDoPedido(p.pedidoId!, nomeDoPontoDe(c)), p.corpo)
}
