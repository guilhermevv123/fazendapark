/**
 * POST /api/comandas/validar-ingresso — Abrir conta → Validar ingresso, na maquininha (19/12/2026).
 *
 * `{ qr }` (o texto do QR lido pela câmera) ou `{ codigo }` (o código impresso). Dá baixa no
 * ingresso pela MESMA decisão da catraca (`validarNaPorta`): mesma trava contra entrar duas
 * vezes, mesmo livro de entradas, mesmo log. O evento sai do próprio ingresso.
 *
 * Resposta curta, pra tela grande e simples: `{ ok, titulo, detalhe }`. Liberado leva também `papel`
 * (25/12/2026, dono: "quando ler o QR, imprime um papelzinho de entrada liberada; se foi combo, meia…").
 *
 * QR do COMBO INTEIRO: `validarNaPorta` libera a primeira parte e avisa `comboInteiro`; as outras que
 * faltam entram aqui, na mesma leitura (na catraca é a tela que faz isso). Até 25/12/2026 a maquininha
 * liberava só 1 pessoa do combo.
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

  const gate = texto(`Maquininha ${c.aparelho ?? ''}`.trim(), 40) ?? 'Maquininha'
  const passar = (parteDoCombo?: number): Promise<any> => validarNaPorta(
    { qr: lido, eventId, gate, ...(parteDoCombo ? { parteDoCombo } : {}) },
    { sessao: { usuarioId: c.usuarioId, orgId: c.orgId } })
  const r: any = await passar()
  const titular = r?.ingresso?.titular ?? r?.titular ?? null
  if (r?.ok) {
    let pessoas = Number(r.pessoas ?? 1)
    if (r.comboInteiro) {
      const fila: number[] = (r.combo?.partes ?? []).filter((p: any) => p.status === 'valido').map((p: any) => Number(p.seq))
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (fila.length) {
          try { const x = await passar(fila.shift()); if (x?.ok) pessoas += Number(x.pessoas ?? 1) } catch (e) {
            console.error('[validar-ingresso] parte do combo falhou', (e as any)?.message ?? e)
          }
        }
      }))
    }
    return {
      ok: true, titulo: 'Liberado',
      detalhe: [titular, pessoas > 1 ? `${pessoas} pessoas` : null].filter(Boolean).join(' · ') || null,
      papel: {
        pessoas, titular, tipo: r.ingresso?.tipo ?? null, lote: r.ingresso?.lote ?? null,
        combo: r.combo ? { inteiro: !!r.comboInteiro, seq: r.combo.seq, tamanho: r.combo.tamanho } : null,
      },
    }
  }
  const titulos: Record<string, string> = {
    ja_usado: 'Já usado', cancelado: 'Cancelado', invalido: 'Inválido', evento_errado: 'Outro evento', fora_da_sessao: 'Fora do horário',
  }
  return { ok: false, titulo: titulos[r?.resultado] ?? 'Não liberado', detalhe: [r?.mensagem, titular].filter(Boolean).join(' · ') }
})
