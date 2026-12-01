/**
 * Catraca de pulseira (Topdata Fit 4): a regra de `/api/catraca/*`.
 *
 * (Não confundir com `catraca.ts`, que é a trava e o livro de entradas do leitor de QR.)
 *
 * ENTRADA: pulseira → comanda aberta → ingresso → a mesma decisão do leitor de QR.
 *
 * SAÍDA (pedido do dono, 27/11): antes de sair a pessoa passa no balcão, a moça lê a
 * pulseira e dá BAIXA na comanda (fecha a conta, paga ou sem consumo). Só depois a catraca
 * gira pra fora. A baixa solta a pulseira (`soltarPulseiras`, motivo `paga`), então quem
 * chega na saída com a pulseira LIVRE é julgado pela última conta dela:
 *   - comanda ainda aberta (mesmo sem consumo)       → nega: passe no balcão
 *   - baixa dada há pouco e ainda não saiu            → libera
 *   - já saiu depois dessa baixa                       → nega: já saiu
 *   - conta encerrada como não paga / cobrada          → nega: procure o gerente
 *   - pulseira trocada ou perdida                      → nega: use a pulseira nova
 *   - pulseira que nunca teve comanda                  → nega: passe no balcão
 *
 * Toda leitura vira uma linha em `catraca_passagens` (056). `leitura_id` nasce na ponte:
 * a ponte reenvia quando a rede engasga e recebe a MESMA resposta, sem contar duas vezes.
 */

export type Consulta = (sql: string, params?: any[]) => Promise<any[]>

/** a baixa vale pra sair por este tempo (paga e vai embora no mesmo dia) */
export const VALIDADE_DA_BAIXA_HORAS = 18

export type AcaoDaCatraca = 'liberar_entrada' | 'liberar_saida' | 'negar'

export interface RespostaDaCatraca {
  acao: AcaoDaCatraca
  mensagem: string
  display: [string, string]
  /** curto, pra máquina: o porquê da decisão (vai pro livro e pra tela da ponte) */
  motivo: string
  nome?: string | null
  contaNumero?: number
  faltaCents?: number
  resultadoCheckin?: string
  /** a mesma leitura já tinha sido respondida (a ponte reenviou) */
  repetida?: boolean
}

/** o visor da Fit 4 tem 2 linhas de 16 letras, sem acento confiável */
export function linhaDoVisor(t: unknown): string {
  return String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ')
    .trim().toUpperCase().slice(0, 16)
}

export function resposta(acao: AcaoDaCatraca, motivo: string, mensagem: string, l1: string, l2: string,
  extra: Partial<RespostaDaCatraca> = {}): RespostaDaCatraca {
  return { acao, motivo, mensagem, display: [linhaDoVisor(l1), linhaDoVisor(l2)], ...extra }
}

export const negar = (motivo: string, mensagem: string, l1: string, l2: string, extra: Partial<RespostaDaCatraca> = {}) =>
  resposta('negar', motivo, mensagem, l1, l2, extra)

/** O id da leitura que a ponte manda: letras, números, `-` e `_`. */
export function leituraIdValido(v: unknown): string | null {
  const s = String(v ?? '').trim()
  return /^[0-9A-Za-z_-]{8,80}$/.test(s) ? s : null
}

/** A resposta já dada a esta leitura. */
export async function respostaJaDada(run: Consulta, orgId: string, leituraId: string): Promise<RespostaDaCatraca | null> {
  const [r] = await run(`SELECT resposta FROM catraca_passagens WHERE org_id = $1 AND leitura_id = $2`, [orgId, leituraId])
  return r ? { ...r.resposta, repetida: true } : null
}

/** Trava por pulseira dentro da transação: duas leituras da mesma pulseira andam em fila. */
export async function travarPulseira(run: Consulta, orgId: string, uid: string): Promise<void> {
  await run(`SELECT pg_advisory_xact_lock(hashtext('catraca:' || $1 || ':' || $2))`, [orgId, uid])
}

interface UltimaConta {
  comanda_id: string
  numero: number
  nome: string
  situacao: string
  baixa_em: Date | null
  fim_motivo: string | null
  baixa_recente: boolean
}

async function ultimaContaDaPulseira(run: Consulta, orgId: string, pulseiraId: string): Promise<UltimaConta | null> {
  const [r] = await run(
    `SELECT v.comanda_id, c.numero, c.nome, c.situacao, v.fim_motivo,
            COALESCE(c.fechada_em, v.fim_em) AS baixa_em,
            COALESCE(c.fechada_em, v.fim_em) > now() - make_interval(hours => $3) AS baixa_recente
       FROM comanda_vinculos v JOIN comandas c ON c.id = v.comanda_id
      WHERE v.org_id = $1 AND v.pulseira_id = $2
      ORDER BY v.inicio_em DESC LIMIT 1`, [orgId, pulseiraId, VALIDADE_DA_BAIXA_HORAS])
  return r ?? null
}

/** Já girou pra fora depois da baixa desta conta? (liberou e desistiu não conta) */
async function jaSaiuDepoisDaBaixa(run: Consulta, orgId: string, comandaId: string, baixaEm: Date | null): Promise<boolean> {
  const r = await run(
    `SELECT 1 FROM catraca_passagens
      WHERE org_id = $1 AND comanda_id = $2 AND acao = 'liberar_saida'
        AND girou IS DISTINCT FROM false AND lida_em >= COALESCE($3::timestamptz, '-infinity')
      LIMIT 1`, [orgId, comandaId, baixaEm])
  return r.length > 0
}

/** A decisão da SAÍDA para uma pulseira sem comanda aberta. */
export async function decidirSaidaLivre(run: Consulta, orgId: string, pulseiraId: string): Promise<{ r: RespostaDaCatraca; comandaId: string | null }> {
  const u = await ultimaContaDaPulseira(run, orgId, pulseiraId)
  if (!u) return { r: negar('sem_comanda', 'Pulseira sem comanda. Passe no balcão.', 'PASSE NO BALCAO', 'SEM COMANDA'), comandaId: null }
  const extra = { nome: u.nome, contaNumero: Number(u.numero) }
  const id = u.comanda_id
  if (u.fim_motivo === 'trocada' || u.fim_motivo === 'perdida') {
    return { r: negar('pulseira_trocada', 'Esta pulseira foi trocada ou dada como perdida. Use a pulseira nova.', 'PULSEIRA', 'TROCADA', extra), comandaId: id }
  }
  if (u.situacao === 'nao_paga' || u.situacao === 'cobrada') {
    return { r: negar('conta_nao_paga', `Comanda ${u.numero} ficou sem pagar. Procure o gerente.`, 'COMANDA SEM', 'PAGAR - GERENTE', extra), comandaId: id }
  }
  if (!['paga', 'paga_depois', 'perdoada'].includes(u.situacao)) {
    return { r: negar('sem_baixa', 'Comanda sem baixa. Passe no balcão.', 'PASSE NO BALCAO', 'SEM BAIXA', extra), comandaId: id }
  }
  if (!u.baixa_recente) {
    return { r: negar('baixa_antiga', 'A baixa desta pulseira é de outro dia. Passe no balcão.', 'PASSE NO BALCAO', 'BAIXA ANTIGA', extra), comandaId: id }
  }
  if (await jaSaiuDepoisDaBaixa(run, orgId, id, u.baixa_em)) {
    return { r: negar('ja_saiu', 'Esta pulseira já saiu.', 'JA SAIU', '', extra), comandaId: id }
  }
  return { r: resposta('liberar_saida', 'baixa_ok', 'Saída liberada.', 'VOLTE SEMPRE', u.nome, extra), comandaId: id }
}

/**
 * A última entrada liberada desta comanda foi de quem desistiu (a catraca liberou e
 * ninguém girou)? Então o "já entrou" do QR é falso: a pessoa não passou.
 */
export async function entradaAnteriorFoiDesistencia(run: Consulta, orgId: string, comandaId: string): Promise<boolean> {
  const [r] = await run(
    `SELECT girou FROM catraca_passagens
      WHERE org_id = $1 AND comanda_id = $2 AND acao = 'liberar_entrada'
      ORDER BY lida_em DESC LIMIT 1`, [orgId, comandaId])
  return !!r && r.girou === false
}

export interface LinhaDoLivro {
  orgId: string
  eventId: string | null
  leituraId: string
  uid: string
  pulseiraId: string | null
  comandaId: string | null
  sentido: 'entrada' | 'saida'
  r: RespostaDaCatraca
  portao?: string | null
  deviceId?: string | null
  offline?: boolean
  manual?: boolean
  lidaEm?: string | null
}

/** Grava no livro. Devolve false se a mesma leitura já estava lá (corrida de reenvio). */
export async function gravarNoLivro(run: Consulta, l: LinhaDoLivro): Promise<boolean> {
  const r = await run(
    `INSERT INTO catraca_passagens (org_id, event_id, leitura_id, uid, pulseira_id, comanda_id, sentido, acao,
       motivo, resposta, portao, device_id, offline, manual, lida_em)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,COALESCE($15::timestamptz, now()))
     ON CONFLICT (org_id, leitura_id) DO NOTHING
     RETURNING id`,
    [l.orgId, l.eventId, l.leituraId, l.uid, l.pulseiraId, l.comandaId, l.sentido, l.r.acao, l.r.motivo,
      JSON.stringify(l.r), l.portao ?? null, l.deviceId ?? null, !!l.offline, !!l.manual, l.lidaEm ?? null])
  return r.length > 0
}

/** Hora da leitura feita sem internet: aceita até 3 dias pra trás e nada no futuro (relógio do PC). */
export function lidaEmAceitavel(v: unknown): string | null {
  if (v == null || v === '') return null
  const t = new Date(String(v)).getTime()
  if (!Number.isFinite(t)) return null
  const agora = Date.now()
  if (t > agora + 10 * 60_000 || t < agora - 3 * 86_400_000) return null
  return new Date(t).toISOString()
}

/** As mensagens curtas do leitor de QR, para o visor. */
export const VISOR_DO_CHECKIN: Record<string, [string, string]> = {
  ja_usado: ['JA ENTROU', 'HOJE'],
  fora_da_sessao: ['INGRESSO NAO E', 'DE HOJE'],
  evento_errado: ['INGRESSO DE', 'OUTRO EVENTO'],
  cancelado: ['INGRESSO', 'CANCELADO'],
  invalido: ['INGRESSO', 'INVALIDO'],
}
