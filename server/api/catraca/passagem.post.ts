/**
 * POST /api/catraca/passagem — uma leitura de pulseira na catraca (Topdata Fit 4 ou o
 * simulador). Quem chama é a PONTE: o programa no PC do portão que conversa com a catraca.
 *
 * `{ leituraId, uid, sentido, eventId, portao?, deviceId?, offline?, lidaEm? }`
 *
 * - `leituraId` nasce na ponte. Reenviar a mesma leitura devolve a mesma resposta.
 * - `offline` + `lidaEm`: leitura feita com a internet fora, que a ponte guardou e manda
 *   agora. A decisão é refeita aqui e fica no livro com a hora real da passagem.
 *
 * A regra está em `utils/catraca-pulseira.ts`. A resposta traz `display`, as duas linhas
 * de 16 letras do visor da catraca.
 */
import { z } from 'zod'
import { q1, tx } from '../../utils/db'
import { reaisTexto, situacaoDaPulseira, uidLimpo } from '../../utils/comandas'
import {
  decidirSaidaLivre, entradaAnteriorFoiDesistencia, gravarNoLivro, leituraIdValido, lidaEmAceitavel,
  negar, resposta, respostaJaDada, travarPulseira, VISOR_DO_CHECKIN, type Consulta, type RespostaDaCatraca,
} from '../../utils/catraca-pulseira'

const Entrada = z.object({
  leituraId: z.string().min(8).max(80),
  uid: z.string().min(1).max(40),
  sentido: z.enum(['entrada', 'saida']),
  eventId: z.string().uuid(),
  portao: z.string().max(40).optional(),
  deviceId: z.string().max(60).optional(),
  offline: z.boolean().optional(),
  lidaEm: z.string().max(40).optional(),
})

export default defineEventHandler(async (event): Promise<RespostaDaCatraca> => {
  const p = Entrada.safeParse(await readBody(event).catch(() => null))
  if (!p.success) throw createError({ statusCode: 400, statusMessage: 'Leitura da catraca inválida' })
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const { sentido, eventId, portao, deviceId } = p.data
  const leituraId = leituraIdValido(p.data.leituraId)
  if (!leituraId) throw createError({ statusCode: 400, statusMessage: 'Id da leitura inválido' })
  const offline = !!p.data.offline
  const lidaEm = offline ? lidaEmAceitavel(p.data.lidaEm) : null

  const ev = await q1(`SELECT id FROM events WHERE id = $1 AND org_id = $2`, [eventId, orgId])
  if (!ev) throw createError({ statusCode: 404, statusMessage: 'Evento não encontrado' })

  const uid = uidLimpo(p.data.uid)

  return tx(async (cl) => {
    const run: Consulta = async (sql, params) => (await cl.query(sql, params)).rows

    const ja = await respostaJaDada(run, orgId, leituraId)
    if (ja) return ja

    const base = { orgId, eventId, leituraId, sentido, portao, deviceId, offline, lidaEm }
    const fechar = async (r: RespostaDaCatraca, pulseiraId: string | null, comandaId: string | null) => {
      const novo = await gravarNoLivro(run, { ...base, uid: uid ?? String(p.data.uid).slice(0, 40), pulseiraId, comandaId, r })
      return novo ? r : ((await respostaJaDada(run, orgId, leituraId)) ?? r)
    }

    if (!uid) return fechar(negar('leitura_falhou', 'Leitura falhou. Encoste a pulseira de novo.', 'LEITURA FALHOU', 'TENTE DE NOVO'), null, null)
    await travarPulseira(run, orgId, uid)
    // a trava pode ter esperado uma leitura igual que acabou de gravar
    const jaDepois = await respostaJaDada(run, orgId, leituraId)
    if (jaDepois) return jaDepois

    const s = await situacaoDaPulseira(orgId, uid)
    if (s.tipo === 'nao_cadastrada') return fechar(negar('nao_cadastrada', 'Pulseira não cadastrada. Procure a bilheteria.', 'PULSEIRA SEM', 'CADASTRO'), null, null)
    if (s.tipo === 'descartada') return fechar(negar('descartada', 'Pulseira descartada. Procure a bilheteria.', 'PULSEIRA', 'DESCARTADA'), null, null)
    if (s.tipo === 'bloqueada') return fechar(negar('bloqueada', `Pulseira bloqueada${s.motivo ? `: ${s.motivo}` : ''}.`, 'PULSEIRA', 'BLOQUEADA'), null, null)

    // ---------------------------------------------------------------- saída
    if (sentido === 'saida') {
      if (s.tipo === 'em_uso') {
        const c = s.conta
        const extra = { nome: c.nome, contaNumero: c.numero, faltaCents: c.faltaCents }
        const r = c.faltaCents > 0
          ? negar('sem_baixa', `Comanda ${c.numero} em aberto: ${reaisTexto(c.faltaCents)}. Passe no balcão.`, 'PASSE NO BALCAO', reaisTexto(c.faltaCents), extra)
          : negar('sem_baixa', `Comanda ${c.numero} sem baixa. Passe no balcão.`, 'PASSE NO BALCAO', 'DAR BAIXA', extra)
        return fechar(r, s.pulseiraId, c.id)
      }
      const { r, comandaId } = await decidirSaidaLivre(run, orgId, s.pulseiraId)
      return fechar(r, s.pulseiraId, comandaId)
    }

    // ---------------------------------------------------------------- entrada
    if (s.tipo === 'livre') return fechar(negar('sem_ingresso', 'Pulseira sem ingresso ligado. Procure a bilheteria.', 'PULSEIRA SEM', 'INGRESSO'), s.pulseiraId, null)
    const c = s.conta
    const extra = { nome: c.nome, contaNumero: c.numero }
    const [ing] = await run(
      `SELECT t.code FROM comandas c JOIN tickets t ON t.id = c.ticket_id WHERE c.id = $1 AND c.org_id = $2`, [c.id, orgId])
    if (!ing) return fechar(negar('sem_ingresso', 'Pulseira sem ingresso ligado. Procure a bilheteria.', 'PULSEIRA SEM', 'INGRESSO', extra), s.pulseiraId, c.id)

    // a mesma porta do leitor de QR: mesma sessão, mesma regra, mesmo livro de entradas
    let ck: any
    try {
      ck = await event.$fetch('/api/checkin', { method: 'POST', body: { qr: ing.code, eventId, gate: portao ?? 'catraca', deviceId } })
    } catch (e: any) {
      // erro do leitor de QR não pode virar 500 na catraca: nega com o motivo e fica no livro
      const msg = e?.data?.statusMessage ?? e?.statusMessage ?? 'Falha ao conferir o ingresso.'
      return fechar(negar('erro_checkin', msg, 'ERRO NO SISTEMA', 'CHAME O GERENTE', extra), s.pulseiraId, c.id)
    }
    const r1 = { ...extra, resultadoCheckin: ck?.resultado }
    if (ck?.resultado === 'ok') {
      return fechar(resposta('liberar_entrada', 'ok', 'Entrada liberada.', 'BEM-VINDO', c.nome, r1), s.pulseiraId, c.id)
    }
    if (ck?.resultado === 'ja_usado' && await entradaAnteriorFoiDesistencia(run, orgId, c.id)) {
      // liberou antes e a pessoa não girou: o ingresso foi marcado, mas ela não passou
      return fechar(resposta('liberar_entrada', 'desistencia_anterior', 'Entrada liberada (não tinha girado antes).', 'BEM-VINDO', c.nome, r1), s.pulseiraId, c.id)
    }
    const [l1, l2] = VISOR_DO_CHECKIN[ck?.resultado] ?? ['ACESSO NEGADO', '']
    return fechar(negar(ck?.resultado ?? 'negado', ck?.mensagem ?? 'Acesso negado.', l1, l2, r1), s.pulseiraId, c.id)
  })
})

