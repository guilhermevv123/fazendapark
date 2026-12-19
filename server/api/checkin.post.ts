/**
 * POST /api/checkin — a catraca.
 *
 * Roda com gente na fila esperando, então otimiza pra: decidir rápido, decidir
 * certo, e NUNCA deixar o mesmo ingresso entrar duas vezes mesmo se dois
 * leitores lerem no mesmo instante (acontece toda hora: dois portões, ou o
 * operador que lê de novo achando que falhou).
 *
 * A trava é o UPDATE condicional: quem grava `usado` primeiro ganha, o segundo
 * vê rowCount 0 e recebe "já entrou". Ler e depois gravar deixaria os dois
 * passarem.
 *
 * TODA leitura vira linha em checkins, inclusive a recusada — é o que permite
 * auditar fila, portão e tentativa de fraude depois. E toda leitura ACEITA
 * vira também uma linha em `entries`, o livro de quem entrou: é de lá que sai
 * a contagem de PESSOAS (uma mesa de 4 é uma leitura e quatro pessoas) e é lá
 * que a entrada feita offline, sem servidor, vai parar quando a rede voltar.
 * Os dois caminhos gravam no mesmo livro, com o mesmo formato de id.
 */
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { q, q1, tx } from '../utils/db'
import {
  ehPassaporte, meiaDoIngresso, mensagemDoPassaporte, passarPassaporte, retratoDoPublico,
  SQL_GRAVA_ENTRADA, SQL_MARCA_ENTRADA, SQL_PRIMEIRA_ENTRADA, SQL_PUBLICO, SQL_ULTIMA_ENTRADA,
} from '../utils/catraca'
import { lerQr, MENSAGEM_CHECKIN, type ResultadoCheckin } from '../utils/ingresso'
import { diaDeUsoDe, limparDiasDeUso, mensagemForaDoDiaDeUso, valeNoDiaDeUso } from '../utils/dias-de-uso'
import { explicarErro } from './admin/evento/index.post'
import { opcoesDeTroca } from '../utils/troca-de-dia'
import { parteDoComboInteiro, SQL_PESSOAS_DO_INGRESSO } from '../utils/combo'
import { pagoDoIngressoNaTroca, SQL_PAGO_DO_INGRESSO, tiposDaTrocaDeDia } from '../utils/troca-de-dia-banco'

/** os campos com o nome da tela: a recusa diz O QUE corrigir (ADM-36), não "Dados inválidos" */
const ROTULOS: Record<string, string> = { qr: 'Código lido', eventId: 'Evento', gate: 'Portão', apenasConsultar: 'Só conferir', entradaId: 'Passagem', deviceId: 'Aparelho', parteDoCombo: 'Pessoa do combo' }

const Entrada = z.object({
  qr: z.string().min(4).max(200),
  eventId: z.string().uuid(),
  gate: z.string().max(40).optional(),
  /** só confere, não marca — pro operador checar antes de deixar entrar */
  apenasConsultar: z.boolean().default(false),
  /**
   * id da passagem, criado no DISPOSITIVO antes de mandar. Opcional: quem não
   * manda ganha um do servidor. Mandar é melhor — se a resposta se perder no
   * caminho e o operador ler de novo, a segunda tentativa carrega o mesmo id e
   * o livro não ganha duas linhas pra uma pessoa só.
   */
  entradaId: z.string().uuid().optional(),
  /** qual tablet. Vira a coluna que explica duas entradas do mesmo ingresso. */
  deviceId: z.string().max(60).optional(),
  /**
   * Combo (050): "a pessoa k DESTE combo" — o QR lido é de uma parte e o porteiro libera outra
   * do mesmo combo (o grupo chegou com um celular só). Quem decide é o banco: a parte k do grupo
   * do código lido; código fora de combo com parte = não encontrado.
   */
  parteDoCombo: z.number().int().min(1).max(100).optional(),
})

/**
 * QR assinado com uma chave que SAIU da lista (troca de `TICKET_KEYS`, ou DT1 sem a chave antiga —
 * ver `utils/ingresso.ts`) não é QR fabricado: é o ingresso de quem pagou, vendido antes da troca.
 * Até 28/09 a porta dizia "Ingresso inválido" pra ele — trocar a chave barrava o público inteiro
 * na entrada. O código de dentro dele vale como o DIGITADO à mão (quem decide é o banco), e a
 * resposta pede pra conferir o documento, igual ao código digitado.
 */
export const AVISO_QR_ANTIGO = 'QR de antes da troca de chave: confira o documento'

export default defineEventHandler(async (event) => {
  return validarNaPorta(await readBody(event), event.context as any)
})

/**
 * A decisão da porta, sem depender do evento HTTP: a catraca chama pela rota acima e a
 * maquininha (Abrir conta → Validar ingresso, 19/12/2026) chama por `/api/comandas/validar-ingresso`,
 * com a sessão do funcionário dela. MESMA trava, mesmo livro, mesmo log: um ingresso não entra
 * duas vezes, seja na catraca, seja na maquininha.
 */
export async function validarNaPorta(corpo: unknown, ctx: any) {
  const resposta: any = await decidir(corpo, ctx)
  // combo (050): toda resposta sobre uma parte diz quem do combo já entrou — DEPOIS da decisão
  const combo = ctx.comboGrupo && resposta && typeof resposta === 'object'
    ? await comboDoIngresso(ctx.comboGrupo, ctx.comboSeq) : null
  const r = combo ? { ...resposta, combo, ...(ctx.comboInteiro ? { comboInteiro: true } : {}) } : resposta
  return ctx.qrAntigo && r && typeof r === 'object'
    ? { ...r, qrAntigo: true, aviso: AVISO_QR_ANTIGO }
    : r
}

/**
 * as partes do combo, na ordem, com o estado de cada uma: "9 de 10 entraram". A parte TRANSFERIDA
 * pra outra pessoa sai como 'transferido': quem entra com ela é o destinatário, pelo código dele —
 * nem o QR do combo inteiro nem "entrar os outros" a liberam.
 */
export async function comboDoIngresso(grupo: string, seq: number) {
  const partes = await q<{ seq: number; status: string }>(
    `SELECT t.combo_seq AS seq,
            CASE WHEN t.status = 'valido' AND EXISTS (SELECT 1 FROM ticket_transfers tr WHERE tr.ticket_id = t.id AND tr.status = 'concluido') THEN 'transferido'
                 ELSE t.status END AS status
       FROM tickets t WHERE t.combo_group = $1 ORDER BY t.combo_seq`, [grupo])
  return { seq: Number(seq), tamanho: partes.length,
           partes: partes.map((p) => ({ seq: Number(p.seq), status: p.status })) }
}

async function decidir(corpo: unknown, ctx: any) {
  const p = Entrada.safeParse(corpo)
  if (!p.success) throw createError({ statusCode: 400, statusMessage: explicarErro(p.error, ROTULOS) })
  const { qr, eventId, gate, apenasConsultar, entradaId, deviceId, parteDoCombo } = p.data

  // Quem leu. O middleware já exigiu sessão nesta rota, então o operador
  // SEMPRE existe aqui. Sem este carimbo, `checkins.operator_id` e
  // `tickets.checked_in_by` ficam nulos pra sempre e a coluna "validado por"
  // da tela de participantes nasce morta — a leitura fica sem dono, que é
  // justamente o que alguém vai querer saber quando um ingresso entrar duas
  // vezes ou entrar sem direito.
  const operador = ctx.sessao?.usuarioId ?? null

  // ---- a cerca desta rota, que a do middleware não alcança ----------------
  // `02.tenant.ts` confere dono pelo id que está na URL. Aqui o evento vem no
  // CORPO, então a cerca tem que ser feita à mão — e sem ela a porta de uma
  // produtora queimava ingresso de outra: bastava o código na mão e um login
  // em qualquer casa da instalação pra derrubar a entrada de uma empresa
  // inteira. O código é público (vai impresso no ingresso).
  const orgDaSessao = ctx.sessao?.orgId ?? null
  if (!orgDaSessao) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })

  const eventoDaCasa = await q1<any>(
    `SELECT id FROM events WHERE id = $1 AND org_id = $2`, [eventId, orgDaSessao])
  // 404, não 403: dizer "existe, mas não é seu" já confirma que aquele id é
  // de um evento real de outra empresa.
  if (!eventoDaCasa) throw createError({ statusCode: 404, statusMessage: 'Evento não encontrado' })

  /**
   * Grava a leitura no log E devolve o retrato do público junto.
   *
   * O retrato vem daqui, e não de uma segunda chamada da tela, por causa de um
   * furo medido em 21/09 com o leitor aberto: os três KPIs do topo ("Pessoas
   * dentro", "Já entraram", "Comparecimento") só eram preenchidos pela rota de
   * sincronização, que com rede boa roda UMA vez, na montagem da página. O
   * operador lia um ingresso, a tela respondia "PODE ENTRAR", e os três
   * números continuavam nos valores da abertura — medido: servidor com
   * `pessoas = 1`, tela mostrando `0`. Um painel que não anda é pior que
   * painel nenhum: ele parece atualizado.
   *
   * Vem em TODA leitura registrada (inclusive a recusada) de propósito: o
   * portão vizinho também está contando gente, e uma recusa aqui é um momento
   * em que o operador olha a tela. Só a consulta ("só conferir") não paga esse
   * preço — ela devolve antes, sem registrar nada.
   *
   * `Promise.all` com o INSERT porque a fila anda: a consulta do retrato não
   * pode somar latência à decisão da porta. E é o MESMO `SQL_PUBLICO` da
   * sincronização — dois retratos calculados em lugares diferentes é como os
   * números voltam a discordar.
   */
  const registrar = async (resultado: ResultadoCheckin, ticketId: string | null, codigo: string) => {
    // "Só conferir" é PERGUNTA, não leitura de porta: não grava nada, em
    // nenhum ramo. Antes só o ramo do ingresso válido respeitava isso — a
    // consulta de um ingresso já usado, cancelado, de outro evento ou
    // inexistente caía aqui e virava linha em `checkins`, inflando as
    // "recusadas" do histórico com perguntas que o operador fez sem ninguém
    // na catraca.
    if (apenasConsultar) {
      return {
        ok: false,
        resultado,
        mensagem: MENSAGEM_CHECKIN[resultado],
        consulta: true as const,
      }
    }
    const [, publico] = await Promise.all([
      q(`INSERT INTO checkins (event_id, ticket_id, code_lido, resultado, gate, operator_id)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [eventId, ticketId, codigo.slice(0, 120), resultado, gate ?? null, operador]),
      q1<any>(SQL_PUBLICO, [eventId]),
    ])
    return {
      ok: resultado === 'ok',
      resultado,
      mensagem: MENSAGEM_CHECKIN[resultado],
      publico: retratoDoPublico(publico),
    }
  }

  // O QR pode vir assinado (DT1:...) ou o operador digitou o código legível.
  const lido = lerQr(qr)
  // chave aposentada: o código lido vale como o digitado (ver AVISO_QR_ANTIGO, acima)
  const qrAntigo = !lido.ok && lido.chaveAposentada === true && !!lido.code
  if (qrAntigo) ctx.qrAntigo = true
  const codigoDoQr = lido.ok || qrAntigo ? lido.code! : qr.trim().toUpperCase()

  if (!lido.ok && lido.motivo === 'assinatura' && !qrAntigo) {
    // Formato certo, assinatura errada = alguém fabricou. Isso é o achado mais
    // importante que esta rota produz; fica marcado como inválido e auditável.
    return registrar('invalido', null, qr)
  }
  if ((lido.ok || qrAntigo) && lido.eventId !== eventId) {
    return registrar('evento_errado', null, qr)
  }

  // QR do COMBO INTEIRO (`<código de uma parte>-COMBO`): a porta libera a primeira parte que ainda
  // não entrou, pelo MESMO caminho da "pessoa k deste combo" — dia, sessão, troca, trava e livro
  // iguais —, e a resposta leva `comboInteiro` pra tela liberar as outras na mesma leitura.
  // Todas já entraram = a parte 1, que responde "já entrou" com o "10 de 10 entraram".
  let codigo = codigoDoQr
  let parte = parteDoCombo
  const daParte = parteDoComboInteiro(codigoDoQr)
  if (daParte) {
    const grupo = await q1<{ combo_group: string | null; livre: number | null; proprio: boolean }>(
      // `proprio`: existe ingresso com o código EXATO (código antigo/manual que termina em -COMBO) —
      // aí ele é ingresso comum, não o QR do grupo
      `SELECT b.combo_group,
              EXISTS (SELECT 1 FROM tickets p WHERE p.code = $3 AND p.org_id = $2) AS proprio,
              (SELECT min(x.combo_seq) FROM tickets x
                WHERE x.combo_group = b.combo_group AND x.status = 'valido'
                  AND NOT EXISTS (SELECT 1 FROM ticket_transfers tr WHERE tr.ticket_id = x.id AND tr.status = 'concluido'))::int AS livre
         FROM tickets b WHERE b.code = $1 AND b.org_id = $2`, [daParte, orgDaSessao, codigoDoQr])
    if (grupo?.combo_group && !grupo.proprio) {
      codigo = daParte
      parte = parteDoCombo ?? grupo.livre ?? 1;
      ctx.comboInteiro = true
    }
  }

  const ingresso = await q1<any>(
    // `half_*` entra aqui porque a portaria é quem PEDE o documento. Sem estes
    // três campos o operador lia só o nome do tipo ("Meia-entrada") e ficava
    // sem saber qual papel pedir — com a fila na frente, que é o problema que
    // a migração 015 existe pra resolver e que morria na borda da consulta.
    // `tt.kind` vem junto porque a meia do BALCÃO nasce sem `half_reason` e
    // sem texto congelado (o gatilho da 015 só derruba a venda online sem
    // motivo). Sem a espécie, esse ingresso volta a chegar na porta sem dizer
    // que é meia — o mesmo furo, por outra porta.
    `SELECT t.id, t.status, t.event_id, t.holder_name, t.checked_in_at,
            t.half_reason, t.half_document, t.half_document_required,
            s.name AS setor, l.name AS lote, tt.name AS tipo, tt.kind AS especie,
            s.sessions_covered,
            es.starts_at AS sessao_inicio, es.ends_at AS sessao_fim,
            -- dias de uso do tipo (047): texto, nunca Date — o pg montaria meia-noite no fuso do servidor
            tt.valid_dates::text[] AS dias_de_uso, ev.timezone AS fuso,
            -- troca de dia (049): o tipo, as pessoas e quanto custou — pra oferecer a diferença na porta
            t.ticket_type_id, ${SQL_PESSOAS_DO_INGRESSO}::int AS pessoas, ${SQL_PAGO_DO_INGRESSO} AS pago_cents,
            COALESCE(tt.admits, s.admits, 1)::int AS pessoas_do_tipo,
            -- combo (050): a parte e o grupo — a porta diz "pessoa 3 de 10" e quantos já entraram
            t.code, t.combo_group, t.combo_seq, t.combo_size,
            -- Volte Mais (037): a portaria avisa "retorno com desconto na consumação"
            (SELECT json_build_object('nome', lp.nome, 'consumacao_bps', lp.consumacao_bps)
               FROM orders o JOIN loyalty_programs lp ON lp.id = o.loyalty_program_id
              WHERE o.id = t.order_id) AS fidelidade
       FROM tickets t
       JOIN sectors s ON s.id = t.sector_id
       JOIN lots l    ON l.id = t.lot_id
       JOIN events ev ON ev.id = t.event_id
       LEFT JOIN ticket_types tt ON tt.id = t.ticket_type_id
       LEFT JOIN event_sessions es ON es.id = t.session_id
      WHERE ${parte
        ? `t.org_id = $2 AND t.combo_seq = $3 AND t.combo_group =
             (SELECT b.combo_group FROM tickets b WHERE b.code = $1 AND b.org_id = $2)
             -- a parte transferida é do destinatário: entra pelo código dele, não pelo do combo
             AND NOT EXISTS (SELECT 1 FROM ticket_transfers tr WHERE tr.ticket_id = t.id AND tr.status = 'concluido')`
        : 't.code = $1 AND t.org_id = $2'}`,
    parte ? [codigo, orgDaSessao, parte] : [codigo, orgDaSessao])
  // O `org_id` no WHERE é o que separa "ingresso de outro evento MEU"
  // (evento_errado, mensagem útil pro público) de "ingresso de outra
  // empresa" — que aqui simplesmente não existe.

  if (!ingresso) return registrar('invalido', null, codigo)
  if (ingresso.combo_group) {
    ctx.comboGrupo = ingresso.combo_group;
    ctx.comboSeq = ingresso.combo_seq
  }
  // a leitura entra no log com o código da PARTE liberada, não o do QR que estava na mão
  const codigoLido = String(ingresso.code ?? codigo)
  if (ingresso.event_id !== eventId) return registrar('evento_errado', ingresso.id, codigoLido)
  if (ingresso.status === 'cancelado') return registrar('cancelado', ingresso.id, codigoLido)
  if (ingresso.status === 'usado') {
    const r = await registrar('ja_usado', ingresso.id, codigoLido)
    return { ...r, ...(await ondeEntrou(ingresso)), titular: ingresso.holder_name }
  }

  // janela da sessão, com 2h de folga antes e depois — chegar cedo é normal
  let foraDaSessao = false
  if (ingresso.sessao_inicio) {
    const agora = Date.now()
    const abre = new Date(ingresso.sessao_inicio).getTime() - 2 * 3600_000
    const fecha = new Date(ingresso.sessao_fim ?? ingresso.sessao_inicio).getTime() + 2 * 3600_000
    foraDaSessao = agora < abre || agora > fecha
  }

  // ---- dia de uso do tipo (047): o ingresso de SEXTA não passa no domingo ----
  // Dono, 07/10: "o ingresso que o cara tem de sexta, ele tenta passar domingo". O dia de hoje é o
  // do calendário no fuso do evento; tipo sem dias marcados passa em qualquer dia (o de sempre).
  const diasDeUso = limparDiasDeUso(ingresso.dias_de_uso)
  const hoje = diaDeUsoDe(new Date(), ingresso.fuso)
  const foraDoDia = !valeNoDiaDeUso(diasDeUso, hoje)
  // Troca de dia (049): o ingresso de outro dia segue barrado, mas a porta já recebe as opções de hoje
  // com a diferença — o porteiro cobra e libera por `/api/portaria/troca-de-dia`. Passaporte não troca.
  const troca = foraDoDia && !ehPassaporte(ingresso.sessions_covered)
    ? await trocaDoIngresso(ingresso, eventId, hoje) : undefined

  /**
   * "Só conferir" responde SEMPRE — inclusive fora da janela da sessão.
   *
   * Até aqui a janela era checada antes, e a consulta de um ingresso fora do
   * horário voltava só "BARRADO / Fora do horário desta sessão", sem titular,
   * sem setor e sem o bloco de meia-entrada. Medido nesta instalação em 21/09:
   * os 23 ingressos de meia do evento semeado estão numa sessão que abre em
   * outubro, e "só conferir" em qualquer um deles devolve exatamente isso —
   * o operador pergunta "o que este cliente precisa trazer?" e recebe silêncio.
   *
   * E é a pior hora pra receber silêncio: quem chega cedo é justamente quem
   * ainda dá tempo de mandar buscar a carteira de estudante em casa. Depois
   * que o portão abre, a resposta "faltou documento" custa a entrada.
   *
   * A consulta não marca nada e não registra leitura — recusar a RESPOSTA não
   * protege coisa nenhuma. O que ela precisa é não MENTIR: o veredito continua
   * negativo (`ok: false`), com a mensagem dizendo que o horário ainda não
   * chegou, e os dados do ingresso vêm junto.
   *
   * A validação de verdade (sem "só conferir") segue barrando e registrando
   * exatamente como antes — é ela que decide quem passa.
   */
  if (apenasConsultar) {
    if (foraDoDia) {
      return {
        ok: false, resultado: 'fora_da_sessao' as const, foraDoDia: true, diasDeUso, troca,
        mensagem: mensagemForaDoDiaDeUso(diasDeUso), consulta: true, ingresso: dadosDoIngresso(ingresso),
      }
    }
    return {
      ok: !foraDaSessao,
      resultado: (foraDaSessao ? 'fora_da_sessao' : 'ok') as const,
      mensagem: foraDaSessao
        ? 'Ainda não é o horário desta sessão — mas o ingresso é válido'
        : 'Válido (não marcado)',
      consulta: true,
      ingresso: dadosDoIngresso(ingresso),
    }
  }

  // Fora do dia volta como `fora_da_sessao` no livro de leituras (é o CHECK de `checkins`), com a
  // frase do dia certo e `foraDoDia` pra tela dizer "NÃO VALE HOJE" em vez de "AINDA NÃO".
  if (foraDoDia) {
    const r = await registrar('fora_da_sessao', ingresso.id, codigoLido)
    return { ...r, mensagem: mensagemForaDoDiaDeUso(diasDeUso), foraDoDia: true, diasDeUso, troca,
             ingresso: dadosDoIngresso(ingresso) }
  }
  if (foraDaSessao) return registrar('fora_da_sessao', ingresso.id, codigoLido)

  // ---- passaporte de vários dias: uma entrada por dia de uso (ADM-04) -----
  // O `UPDATE … SET status = 'usado'` de baixo queimava o passaporte de 3 dias na 1ª leitura e
  // o leitor dizia JÁ USADO no dia 2. Só setor com `sessions_covered > 1` vem por aqui; o
  // ingresso de um dia segue exatamente o caminho de sempre, sem consulta a mais.
  if (ehPassaporte(ingresso.sessions_covered)) {
    const pp = await tx((c) => passarPassaporte(c, {
      ticketId: ingresso.id, orgId: orgDaSessao, operador, entradaId: entradaId ?? randomUUID(),
      gate: gate ?? null, deviceId: deviceId ?? null, novoId: randomUUID,
    }))
    const mensagem = mensagemDoPassaporte(pp)
    if (pp.resultado === 'fora_da_sessao') {
      return { ...(await registrar('fora_da_sessao', ingresso.id, codigoLido)), mensagem }
    }
    if (pp.resultado === 'ja_usado') {
      const r = await registrar('ja_usado', ingresso.id, codigoLido)
      // "já entrou HOJE": a passagem que responde é a mais recente, não a do 1º dia
      return { ...r, mensagem, ...(await ondeEntrou(ingresso, SQL_ULTIMA_ENTRADA)), titular: ingresso.holder_name }
    }
    const r = await registrar('ok', ingresso.id, codigoLido)
    return { ...r, mensagem, ingresso: dadosDoIngresso(ingresso), pessoas: pp.pessoas,
             passaporte: { dia: pp.dia, dias: pp.dias } }
  }

  // ---- a trava: só um UPDATE consegue virar 'usado' -----------------------
  // A instrução mora em utils/catraca.ts pra que o teste rode exatamente
  // esta, e não uma cópia que envelhece sozinha.
  //
  // O livro de entradas é escrito na MESMA transação: um carimbo sem linha no
  // livro é uma pessoa dentro do parque que o relatório de público não conta,
  // e é o tipo de furo que só aparece no fim da noite, quando a conferência
  // não fecha e ninguém sabe qual das duas telas está errada.
  const passagem = await tx(async (c) => {
    const r = await c.query(SQL_MARCA_ENTRADA, [ingresso.id, operador])
    if (r.rowCount !== 1) return null

    const gravar = (id: string) => c.query(SQL_GRAVA_ENTRADA,
      [id, ingresso.id, orgDaSessao, gate ?? null, deviceId ?? null, operador, false, null])

    let livro = await gravar(entradaId ?? randomUUID())
    // `RETURNING` vazio só acontece se o id mandado pelo dispositivo já estiver
    // no livro (dois eventos diferentes reusando o mesmo uuid — bug de quem
    // chama). O carimbo já foi dado e a pessoa está passando: a saída certa é
    // registrar com um id novo, não devolver erro pra uma fila que anda.
    if (livro.rowCount !== 1) livro = await gravar(randomUUID())
    return { pessoas: Number(livro.rows[0]?.people ?? 1) }
  })

  if (!passagem) {
    const r = await registrar('ja_usado', ingresso.id, codigoLido)
    return { ...r, ...(await ondeEntrou(ingresso)), titular: ingresso.holder_name }
  }

  const r = await registrar('ok', ingresso.id, codigoLido)
  return { ...r, ingresso: dadosDoIngresso(ingresso), pessoas: passagem.pessoas }
}

/** as opções de troca de dia deste ingresso pra hoje (049), com o que ele custou */
async function trocaDoIngresso(i: any, eventId: string, hoje: string) {
  const tipos = await tiposDaTrocaDeDia(eventId)
  const pessoas = Number(i.pessoas ?? 1)
  const pessoasDoTipo = Number(i.pessoas_do_tipo ?? pessoas)
  const pagoCents = pagoDoIngressoNaTroca(i.pago_cents, i.ticket_type_id, tipos, pessoas, pessoasDoTipo)
  return { hoje, pagoCents, pessoas,
           opcoes: opcoesDeTroca({ tipo: i.tipo, pessoas, pessoasDoTipo, pagoCents }, tipos, hoje) }
}

function dadosDoIngresso(i: any) {
  return {
    titular: i.holder_name,
    setor: i.setor,
    lote: i.lote,
    tipo: i.tipo,
    // null quando o ingresso é inteira — a tela só mostra o bloco quando há
    // algo a pedir. Ver `meiaDoIngresso` em utils/catraca.ts.
    meia: meiaDoIngresso(i),
    // Volte Mais (037): retorno com desconto — a portaria pode avisar do desconto na consumação
    fidelidade: i.fidelidade && Number(i.fidelidade.consumacao_bps) > 0
      ? { nome: String(i.fidelidade.nome), consumacaoPct: Number(i.fidelidade.consumacao_bps) / 100 }
      : null,
  }
}

/**
 * Onde e quando este ingresso já passou.
 *
 * "Este ingresso já entrou" com a fila andando e o cliente jurando que não
 * entrou não resolve nada — e era só isso que a porta dizia. Com o portão e a
 * hora, o operador responde em dois segundos e a fila volta a andar. Cai pro
 * `checked_in_at` do ingresso quando a passagem é anterior ao livro.
 */
async function ondeEntrou(i: any, sql = SQL_PRIMEIRA_ENTRADA) {
  const e = await q1<any>(sql, [i.id])
  return {
    entrouEm: e?.entered_at ?? i.checked_in_at,
    portao: e?.gate ?? null,
    operadorEntrada: e?.operador ?? null,
    entrouOffline: e?.offline ?? false,
  }
}
