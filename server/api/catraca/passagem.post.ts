/**
 * POST /api/catraca/passagem — a catraca de pulseira (Topdata Fit 4 e o simulador).
 *
 * Quem chama é a PONTE (o programa no PC do portão que conversa com a catraca pelo SDK
 * EasyInner) ou o simulador do painel. A catraca só sabe três coisas: o número da pulseira,
 * de que lado ela foi lida e se deve girar. Toda a regra fica aqui.
 *
 * Entrada: pulseira → conta do bar (comanda) → ingresso ligado a ela → a MESMA decisão do
 * leitor de QR (`/api/checkin`): dia de uso, sessão, "já entrou", combo, trava contra dois
 * leitores ao mesmo tempo e o livro de entradas. Nada de regra copiada: a catraca chama a
 * rota da portaria com o código do ingresso, como se o porteiro tivesse digitado.
 *
 * Saída: conta do bar com valor em aberto não sai (passa no caixa primeiro). Sem conta, ou
 * com a conta zerada, a catraca gira.
 *
 * A resposta traz `display`: as duas linhas de 16 letras que a catraca mostra no visor.
 */
import { z } from 'zod'
import { q1 } from '../../utils/db'
import { reaisTexto, situacaoDaPulseira, uidLimpo } from '../../utils/comandas'

const Entrada = z.object({
  uid: z.string().min(1).max(40),
  sentido: z.enum(['entrada', 'saida']),
  eventId: z.string().uuid(),
  portao: z.string().max(40).optional(),
  deviceId: z.string().max(60).optional(),
})

export type AcaoDaCatraca = 'liberar_entrada' | 'liberar_saida' | 'negar'

export interface RespostaDaCatraca {
  acao: AcaoDaCatraca
  mensagem: string
  display: [string, string]
  nome?: string | null
  contaNumero?: number
  faltaCents?: number
  resultadoCheckin?: string
}

/** o visor da Fit 4 tem 2 linhas de 16 letras, sem acento confiável */
export function linhaDoVisor(t: string): string {
  return t.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().slice(0, 16)
}

function negar(mensagem: string, l1: string, l2: string, extra: Partial<RespostaDaCatraca> = {}): RespostaDaCatraca {
  return { acao: 'negar', mensagem, display: [linhaDoVisor(l1), linhaDoVisor(l2)], ...extra }
}

export default defineEventHandler(async (event): Promise<RespostaDaCatraca> => {
  const p = Entrada.safeParse(await readBody(event))
  if (!p.success) throw createError({ statusCode: 400, statusMessage: 'Leitura da catraca inválida' })
  const { uid: uidBruto, sentido, eventId, portao, deviceId } = p.data
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })

  const uid = uidLimpo(uidBruto)
  if (!uid) return negar('Leitura falhou. Encoste a pulseira de novo.', 'LEITURA FALHOU', 'TENTE DE NOVO')

  const s = await situacaoDaPulseira(orgId, uid)
  if (s.tipo === 'nao_cadastrada') return negar('Pulseira não cadastrada. Procure a bilheteria.', 'PULSEIRA SEM', 'CADASTRO')
  if (s.tipo === 'descartada') return negar('Pulseira descartada. Procure a bilheteria.', 'PULSEIRA', 'DESCARTADA')
  if (s.tipo === 'bloqueada') return negar(`Pulseira bloqueada${s.motivo ? `: ${s.motivo}` : ''}.`, 'PULSEIRA', 'BLOQUEADA')

  if (sentido === 'saida') {
    if (s.tipo === 'em_uso' && s.conta.faltaCents > 0) {
      return negar(`Conta ${s.conta.numero} em aberto: ${reaisTexto(s.conta.faltaCents)}. Passe no caixa.`,
        'PASSE NO CAIXA', reaisTexto(s.conta.faltaCents),
        { nome: s.conta.nome, contaNumero: s.conta.numero, faltaCents: s.conta.faltaCents })
    }
    const nome = s.tipo === 'em_uso' ? s.conta.nome : null
    return { acao: 'liberar_saida', mensagem: 'Saída liberada.', nome,
             display: [linhaDoVisor('VOLTE SEMPRE'), linhaDoVisor(nome ?? '')] }
  }

  // ---- entrada
  if (s.tipo === 'livre') return negar('Pulseira sem ingresso ligado. Procure a bilheteria.', 'PULSEIRA SEM', 'INGRESSO')
  const ing = await q1<{ code: string }>(
    `SELECT t.code FROM comandas c JOIN tickets t ON t.id = c.ticket_id
      WHERE c.id = $1 AND c.org_id = $2`, [s.conta.id, orgId])
  if (!ing) return negar('Pulseira sem ingresso ligado. Procure a bilheteria.', 'PULSEIRA SEM', 'INGRESSO',
    { nome: s.conta.nome, contaNumero: s.conta.numero })

  // a mesma porta do leitor de QR: mesma sessão, mesma regra, mesmo livro
  const r: any = await event.$fetch('/api/checkin', {
    method: 'POST',
    body: { qr: ing.code, eventId, gate: portao ?? 'catraca', deviceId },
  })
  const extra = { nome: s.conta.nome, contaNumero: s.conta.numero, resultadoCheckin: r?.resultado }
  if (r?.resultado === 'ok') {
    return { acao: 'liberar_entrada', mensagem: 'Entrada liberada.', ...extra,
             display: [linhaDoVisor('BEM-VINDO'), linhaDoVisor(s.conta.nome)] }
  }
  const curto: Record<string, [string, string]> = {
    ja_usado: ['JA ENTROU', 'HOJE'],
    fora_da_sessao: ['INGRESSO NAO E', 'DE HOJE'],
    evento_errado: ['INGRESSO DE', 'OUTRO EVENTO'],
    cancelado: ['INGRESSO', 'CANCELADO'],
    invalido: ['INGRESSO', 'INVALIDO'],
  }
  const [l1, l2] = curto[r?.resultado] ?? ['ACESSO NEGADO', '']
  return negar(r?.mensagem ?? 'Acesso negado.', l1, l2, extra)
})
