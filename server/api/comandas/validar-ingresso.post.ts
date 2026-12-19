/**
 * POST /api/comandas/validar-ingresso — Abrir conta → Validar ingresso, na maquininha (19/12/2026).
 *
 * `{ qr }` (o texto do QR lido pela câmera) ou `{ codigo }` (o código impresso). Dá baixa no
 * ingresso pela MESMA decisão da catraca (`validarNaPorta`): mesma trava contra entrar duas
 * vezes, mesmo livro de entradas, mesmo log. O evento sai do próprio ingresso.
 *
 * Resposta curta, pra tela grande e simples: `{ ok, titulo, detalhe }`.
 */
import { exigirFuncao, texto } from '../../utils/comandas'
import { lerQr } from '../../utils/ingresso'
import { q1 } from '../../utils/db'
import { validarNaPorta } from '../checkin.post'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  const b = (await readBody<{ qr?: string; codigo?: string }>(event)) ?? {}
  const lido = String(b.qr ?? b.codigo ?? '').trim()
  if (lido.length < 4) return { ok: false, titulo: 'Leia o QR', detalhe: 'Leia o QR do ingresso ou digite o código dele.' }

  // de qual evento é: o QR assinado diz; o código digitado (ou de combo inteiro) é achado no banco
  const qr = lerQr(lido)
  const codigo = (qr.code ?? lido).toUpperCase().replace(/-COMBO$/, '')
  const t = await q1<{ event_id: string }>(
    `SELECT event_id FROM tickets WHERE org_id = $1 AND upper(code) = $2`, [c.orgId, codigo])
  const eventId = t?.event_id ?? (qr.ok ? qr.eventId : null)
  if (!eventId) return { ok: false, titulo: 'Não encontrado', detalhe: 'Este ingresso não é do parque. Confira o código.' }

  const r: any = await validarNaPorta(
    { qr: lido, eventId, gate: texto(`Maquininha ${c.aparelho ?? ''}`.trim(), 40) ?? 'Maquininha' },
    { sessao: { usuarioId: c.usuarioId, orgId: c.orgId } },
  )
  const titular = r?.ingresso?.titular ?? r?.titular ?? null
  if (r?.ok) {
    const pessoas = Number(r.pessoas ?? 1)
    return { ok: true, titulo: 'Liberado', detalhe: [titular, pessoas > 1 ? `${pessoas} pessoas` : null].filter(Boolean).join(' · ') || null }
  }
  const titulos: Record<string, string> = {
    ja_usado: 'Já usado', cancelado: 'Cancelado', invalido: 'Inválido', evento_errado: 'Outro evento', fora_da_sessao: 'Fora do horário',
  }
  return { ok: false, titulo: titulos[r?.resultado] ?? 'Não liberado', detalhe: [r?.mensagem, titular].filter(Boolean).join(' · ') }
})
