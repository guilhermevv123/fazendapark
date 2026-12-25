/**
 * POST /api/comandas/vender-ingresso — Abrir conta → Comprar ingresso, na maquininha (20/12/2026,
 * pedido do dono: "na hora que ela compra, sai o QR impresso, vai pro WhatsApp dela e já entrega
 * o cartão; tudo vinculado ao CPF").
 *
 * A venda é a do BALCÃO do painel (`venderNoBalcao`): mesmas travas, ingresso emitido
 * no mesmo commit, dinheiro no relatório da bilheteria. O que muda é só de onde vem o caixa:
 *   - cada maquininha vira um ponto de venda do evento ("Maquininha <nome>"), criado na 1ª venda;
 *   - o caixa desse ponto abre sozinho (fundo zero) e é fechado no painel, como os outros.
 * SEM nome nem CPF (25/12/2026, dono: "já vai fazer na hora de pegar o cartão"): o ingresso é o papel
 * da venda e a tela pede só o telefone (opcional). Maquininha com a tela antiga ainda manda o
 * comprador: aí os dados são conferidos e usados como antes (titular no ingresso, link no WhatsApp).
 *
 * `entrarAgora` (25/12/2026, dono: "a moça está vendendo e lendo o QR; entrar como vendido já"): a
 * venda já dá a entrada, pela MESMA decisão da portaria (`validarNaPorta`: trava, livro, log). Cada
 * ingresso volta com `entrou`; o que a porta não deixa entrar agora (outro dia, fora do horário)
 * volta `entrou: false` e a tela imprime o QR dele. A tela antiga não manda isto: segue lendo o QR.
 */
import { q, q1 } from '../../utils/db'
import { cpfValido } from '../../utils/documento'
import { montarQr } from '../../utils/ingresso'
import { codigoDeDevolucao } from '../../utils/codigo-devolucao'
import { autorDaRequisicao, registrarAuditoria } from '../../utils/auditoria'
import { configDaComanda, exigirFuncao, recusa, telefoneLimpo, texto } from '../../utils/comandas'
import { venderNoBalcao } from '../admin/evento/[id]/pdv/venda.post'
import { validarNaPorta } from '../checkin.post'

interface Corpo {
  eventoId?: string
  itens?: unknown
  forma?: string
  recebidoCents?: number | null
  chave?: string | null
  comprador?: { nome?: string; documento?: string; telefone?: string } | null
  entrarAgora?: boolean
}

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  // só a maquininha marcada no painel vende (065, dono: "lança apenas na maquininha 8")
  const b = ((await readBody<Corpo>(event)) ?? {}) as Corpo

  const documento = String(b.comprador?.documento ?? '').replace(/\D/g, '') || null
  if (documento && !cpfValido(documento)) recusa('CPF inválido. Confira os números.', 'cpf')
  const fone = String(b.comprador?.telefone ?? '').trim() ? telefoneLimpo(b.comprador?.telefone) : null
  if (b.comprador?.telefone && !fone) recusa('WhatsApp inválido. Digite com DDD.', 'telefone')
  const nome = texto(b.comprador?.nome, 120) || null

  // o evento tem que ser desta organização (a venda do painel confia no porteiro de /api/admin)
  const ev = await q1<{ id: string; org_id: string }>(
    `SELECT id, org_id FROM events WHERE id = $1 AND org_id = $2 AND excluido_em IS NULL`,
    [String(b.eventoId ?? ''), c.orgId])
  if (!ev) recusa('Evento não encontrado. Volte e escolha de novo.', 'evento')

  // quem vende, para a auditoria e o "vendido por" do pedido
  ;(event.context as any).sessao = {
    usuarioId: c.usuarioId, orgId: c.orgId, email: c.email ?? null,
    nome: c.maquininhaId ? `Maquininha ${c.nome}` : c.nome,
  }

  // ------------------------------------------------ o ponto desta maquininha
  const nomeDoPonto = (c.maquininhaId ? `Maquininha ${c.nome}` : `Comandas ${c.nome}`).slice(0, 60)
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
        depois: { ponto: nomeDoPonto, fundoCents: 0, por: (event.context as any).sessao.nome, sozinho: true },
      })
    }
    turno = novo ?? await acharTurno()
  }
  if (!turno) recusa('Não deu para abrir o caixa desta maquininha. Tente de novo.', 'caixa')

  const recibo: any = await venderNoBalcao(event, ev!.id, {
    turnoId: turno!.id,
    itens: b.itens,
    forma: b.forma,
    recebidoCents: b.recebidoCents ?? null,
    comprador: nome || documento || fone ? { nome, documento, telefone: fone } : null,
    chave: b.chave ?? null,
  }, { acrescimoPresencialCents: (await configDaComanda(c.orgId)).acrescimoPresencialCents, documentoVistoNaHora: true })

  const ingressos: any[] = (recibo.ingressos ?? []).map((t: any) => ({ ...t, qr: montarQr(t.codigo, ev!.id), entrou: false, pessoas: 1, devolucao: codigoDeDevolucao(t.id), comboSeq: null, comboPessoas: null }))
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
        const r: any = await validarNaPorta({ qr: t.qr, eventId: ev!.id, gate }, { sessao: { usuarioId: c.usuarioId, orgId: c.orgId } })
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
       ON CONFLICT DO NOTHING`, [c.orgId, ev!.id, recibo.pedidoId, `55${fone}`, nome,
      todosEntraram ? 'desligado' : 'na_fila', todosEntraram ? 'entrada liberada na venda: só o telefone guardado' : null])
  }

  return { ...recibo, ingressos }
})
