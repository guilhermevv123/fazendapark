/**
 * POST /api/comandas/abrir — abre a conta e liga a pulseira a ela.
 *
 * Dois caminhos, e os dois terminam com um contato CONFIRMADO de quem responde pela conta:
 *
 * - `modo: 'ingresso'` + `qr` ou `codigoIngresso`: o responsável é quem COMPROU (o contato
 *   que pagou pelo Asaas). Quem usa a pulseira pode ser outra pessoa do grupo
 *   ("Acompanhante 2 de João"); a cobrança vai pro João.
 * - `modo: 'manual'` + nome/telefone (+ CPF): o código de 4 números enviado ao WhatsApp
 *   precisa voltar certo. Sem ele, só o PIN do gerente abre (e a conta fica marcada como
 *   "dados não confirmados").
 *
 * Abrir conta precisa de internet: é a confirmação do contato que segura a cobrança.
 */
import { configDaComanda, cpfValido, idadeEm, liberacaoDoGerente, nascimentoLimpo, recusa, registrar, resumoDaComanda, telefoneLimpo, texto, uidLimpo, exigirFuncao } from '../../utils/comandas'
import { acharIngresso } from '../../utils/comandas-ingresso'
import { conferirCodigo } from '../../utils/comandas-whatsapp'
import { conferirCpfDoCartao, ingressoDoCpf } from '../../utils/comandas-cpf'
import { tx } from '../../utils/db'

interface Corpo {
  uid?: string
  modo?: 'ingresso' | 'manual' | 'rapido' | 'cartao'
  qr?: string
  codigoIngresso?: string
  nome?: string
  telefone?: string
  documento?: string
  endereco?: string
  /** data de nascimento de quem usa a pulseira (DD/MM/AAAA): a idade sai dela */
  nascimento?: string
  codigo?: string
  menor?: boolean
  limiteCents?: number
  observacao?: string
  pontoId?: string
  pin?: string
}

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  const b = (await readBody<Corpo>(event)) ?? {}
  const uid = uidLimpo(b.uid)
  if (!uid) recusa('Encoste a pulseira no leitor para abrir a conta.', 'sem_pulseira')
  const config = await configDaComanda(c.orgId)

  // idade de quem vai usar a pulseira: pela data de nascimento (sem ela, vale a marcação "menor")
  // Entregar cartão (19/12/2026): a data de nascimento é obrigatória e confere com o CPF;
  // a idade (maior/menor de 18) sai dela, sem botão de marcar.
  const conferido = b.modo === 'cartao' ? await conferirCpfDoCartao(c.orgId, b.documento, b.nascimento) : null
  const nascimento = conferido ? conferido.nascimento : (b.nascimento ? nascimentoLimpo(b.nascimento) : null)
  if (b.nascimento && !nascimento) recusa('Data de nascimento inválida. Use dia/mês/ano, ex.: 25/03/1990.', 'nascimento')
  // nos outros caminhos a data não é pedida (15/12/2026): vale a marcação "menor" do atendente
  const menor = nascimento ? idadeEm(nascimento) < 18 : !!b.menor

  let dados: {
    nome: string; responsavelNome: string; telefone: string | null; email: string | null; documento: string | null; endereco: string | null
    origem: 'ingresso' | 'whatsapp' | 'gerente' | 'atendimento'; confirmados: boolean
    ticketId: string | null; orderId: string | null; customerId: string | null
  }

  if (b.modo === 'ingresso') {
    const t = await acharIngresso(c.orgId, { qr: b.qr, codigo: b.codigoIngresso })
    if (t.jaTemConta) {
      recusa(`Este ingresso já tem a conta ${t.jaTemConta.numero} aberta (${t.jaTemConta.nome}). Use a pulseira dela ou troque a pulseira no caixa.`, 'ingresso_ja_tem_conta')
    }
    dados = {
      nome: texto(b.nome, 120) ?? t.nomeSugerido,
      responsavelNome: t.responsavel.nome,
      telefone: telefoneLimpo(t.responsavel.telefone),
      email: t.responsavel.email ?? null,
      documento: t.responsavel.documento ?? null,
      endereco: texto(b.endereco, 300),
      origem: 'ingresso',
      confirmados: true,
      ticketId: t.ingresso.id,
      orderId: t.orderId,
      customerId: t.customerId,
    }
  } else if (b.modo === 'cartao') {
    // Entregar cartão (19/12/2026, pedido do dono): CPF, telefone e nome completo, sem código no
    // WhatsApp e sem endereço — a fila da portaria anda. O CPF liga a conta ao cadastro de cliente
    // (quem já comprou ingresso aparece no painel com o histórico); na maquininha não aparece nada.
    const nome = texto(b.nome, 120)
    const fone = telefoneLimpo(b.telefone)
    const doc = conferido!.documento
    if (!fone) recusa('Telefone inválido. Digite com DDD.', 'telefone')
    if (!nome || nome.trim().split(/\s+/).length < 2) recusa('Digite o nome completo (nome e sobrenome).', 'nome')
    const cliente = conferido!.cliente
    // 20/12/2026 (dono): CPF com ingresso do evento de hoje (site ou maquininha) → a conta já nasce ligada a ele
    const ing = await ingressoDoCpf(c.orgId, doc)
    dados = { nome, responsavelNome: nome, telefone: fone, email: cliente?.email ?? null, documento: doc, endereco: null,
      origem: 'atendimento', confirmados: false, ticketId: ing?.id ?? null, orderId: ing?.orderId ?? null,
      customerId: cliente?.id ?? ing?.customerId ?? null }
  } else if (b.modo === 'rapido') {
    // Pulseira nova no meio de um pedido (pedido do dono, 11/11/2026): a conta abre na hora,
    // só com o nome que o atendente digitou, e o pedido é gravado. O contato fica "não
    // confirmado" — o caixa completa os dados quando o cliente for pagar.
    const nome = texto(b.nome, 60)
    if (!nome || nome.length < 2) recusa('Digite o nome do cliente.', 'nome')
    dados = { nome, responsavelNome: nome, telefone: telefoneLimpo(b.telefone) ?? null, email: null, documento: null, endereco: null,
      origem: 'atendimento', confirmados: false, ticketId: null, orderId: null, customerId: null }
  } else {
    const nome = texto(b.nome, 120)
    const fone = telefoneLimpo(b.telefone)
    if (!nome || nome.length < 3) recusa('Digite o nome completo do cliente.', 'nome')
    if (!fone) recusa('Telefone inválido. Digite com DDD.', 'telefone')
    const doc = cpfValido(b.documento)
    if (!doc) recusa(b.documento ? 'CPF inválido. Confira os 11 números.' : 'Digite o CPF do cliente.', 'documento')
    const endereco = texto(b.endereco, 300)
    if (!endereco || endereco.length < 5) recusa('Digite o endereço do cliente (rua, número e cidade).', 'endereco')
    let origem: 'whatsapp' | 'gerente' = 'whatsapp'
    let confirmados = true
    if (config.exigeCodigoWhatsapp) {
      const certo = b.codigo ? await conferirCodigo(c.orgId, fone, b.codigo) : false
      if (!certo) {
        // sem o código, só o gerente (ou o PIN dele) abre — e a conta fica marcada
        const g = b.pin || c.nivel === 'gerente' ? await liberacaoDoGerente(c, b.pin) : null
        if (!g) recusa(b.codigo ? 'Código errado ou vencido. Peça um novo.' : 'Falta o código que chegou no WhatsApp do cliente.', 'codigo')
        origem = 'gerente'
        confirmados = false
      }
    }
    dados = { nome, responsavelNome: nome, telefone: fone, email: null, documento: doc, endereco, origem, confirmados,
      ticketId: null, orderId: null, customerId: null }
  }

  const limite = Number.isInteger(b.limiteCents) && b.limiteCents! >= 0 ? b.limiteCents! : config.limitePadraoCents
  if (limite !== config.limitePadraoCents && c.nivel !== 'gerente') {
    const g = await liberacaoDoGerente(c, b.pin)
    if (!g) recusa('Só o gerente muda o limite da conta.', 'precisa_gerente')
  }

  const id = await tx(async (cl) => {
    // a pulseira: cadastrada, livre e não bloqueada. Pulseira nova no caixa/gerente é cadastrada na hora.
    let pu = (await cl.query(`SELECT * FROM comanda_pulseiras WHERE org_id = $1 AND uid = $2 FOR UPDATE`, [c.orgId, uid])).rows[0]
    if (!pu) {
      // duas maquininhas com a mesma pulseira nova ao mesmo tempo: a 2ª dava erro 500 (auditoria 24/12)
      pu = (await cl.query(`INSERT INTO comanda_pulseiras (org_id, uid, criado_por) VALUES ($1,$2,$3)
                             ON CONFLICT (org_id, uid) DO NOTHING RETURNING *`, [c.orgId, uid, c.usuarioId])).rows[0]
        ?? (await cl.query(`SELECT * FROM comanda_pulseiras WHERE org_id = $1 AND uid = $2 FOR UPDATE`, [c.orgId, uid])).rows[0]
      await registrar(cl, c, { acao: 'pulseira_cadastrada', descricao: `Pulseira ${uid} cadastrada na abertura de conta` })
    }
    if (pu.descartada) recusa('Esta pulseira foi descartada. Use outra.', 'descartada')
    if (pu.bloqueada) recusa('Esta pulseira está bloqueada. Chame o gerente.', 'bloqueada')
    const emUso = (await cl.query(
      `SELECT co.id, co.responsavel_documento, co.ticket_id, co.aberta_em FROM comanda_vinculos v JOIN comandas co ON co.id = v.comanda_id
        WHERE v.pulseira_id = $1 AND v.fim_em IS NULL`, [pu.id])).rows[0]
    // REPETIÇÃO (24/12/2026, auditoria "nada duplicado"): a 1ª tentativa abriu a conta mas a resposta
    // se perdeu; o atendente encosta de novo. Mesma pulseira, mesmo CPF (ou mesmo ingresso), aberta
    // há poucos minutos = é a MESMA abertura: devolve a conta em vez de "já está em uso" (que fazia
    // pegar outro cartão e abrir 2 contas pra mesma pessoa).
    if (emUso && Date.now() - new Date(emUso.aberta_em).getTime() < 10 * 60_000
      && ((dados.documento && emUso.responsavel_documento === dados.documento) || (dados.ticketId && emUso.ticket_id === dados.ticketId))) {
      return emUso.id as string
    }
    if (emUso) recusa('Esta pulseira já está numa conta aberta. Encoste de novo para ver.', 'em_uso')

    const nova = (await cl.query(
      `INSERT INTO comandas (org_id, nome, responsavel_nome, responsavel_telefone, responsavel_email, responsavel_documento,
                             origem, dados_confirmados, ticket_id, order_id, customer_id, limite_cents, menor_de_idade,
                             observacao, aberta_por, aberta_no_ponto, responsavel_endereco, nascimento)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
               (SELECT id FROM comanda_pontos WHERE org_id = $1 AND id::text = $16), $17, $18::date)
       RETURNING id, numero`,
      [c.orgId, dados.nome, dados.responsavelNome, dados.telefone, dados.email, dados.documento, dados.origem,
        dados.confirmados, dados.ticketId, dados.orderId, dados.customerId, limite, menor,
        texto(b.observacao, 300), c.usuarioId, String(b.pontoId ?? ''), dados.endereco, nascimento])).rows[0]
    await cl.query(`INSERT INTO comanda_vinculos (org_id, comanda_id, pulseira_id, inicio_por) VALUES ($1,$2,$3,$4)`,
      [c.orgId, nova.id, pu.id, c.usuarioId])
    await registrar(cl, c, {
      comandaId: nova.id,
      acao: 'abrir',
      descricao: `Conta ${nova.numero} aberta para ${dados.nome} com a pulseira ${uid}`
        + (dados.origem === 'ingresso' ? ` — responsável ${dados.responsavelNome} (comprador do ingresso)` : '')
        + (dados.origem === 'whatsapp' ? ' — telefone confirmado pelo código no WhatsApp' : '')
        + (dados.origem === 'gerente' ? ' — ABERTA SEM CÓDIGO, liberada pelo gerente' : '')
        + (b.modo === 'cartao' ? (dados.customerId ? ' — cartão entregue; CPF já é cliente do parque' : ' — cartão entregue; CPF sem cadastro de cliente') : '')
        + (b.modo === 'cartao' && dados.ticketId ? ' — ligada ao ingresso comprado no CPF' : '')
        + (menor ? ' — pulseira de MENOR (sem itens +18)' : ''),
      detalhes: { uid, origem: dados.origem, limiteCents: limite },
    })
    return nova.id as string
  })

  return { conta: await resumoDaComanda(c.orgId, id) }
})
