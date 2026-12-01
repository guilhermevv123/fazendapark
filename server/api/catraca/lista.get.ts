/**
 * GET /api/catraca/lista?eventId= — as pulseiras que podem ENTRAR agora, para a ponte guardar
 * e seguir funcionando se a internet cair.
 *
 * Candidatas: pulseira em uso, ligada a um ingresso válido (ainda não usado) do evento. Cada
 * uma passa pelo leitor de QR no modo "só conferir" (não marca nada): só entra na lista quem
 * o leitor deixaria entrar AGORA (dia de uso, horário da sessão). Assim a regra é uma só.
 * A ponte pede a lista de novo de tempos em tempos enquanto há internet.
 *
 * A SAÍDA não entra na lista: sem sistema não dá pra saber se houve baixa no balcão, então
 * sem internet a saída só abre na mão do gerente.
 */
import { q, q1 } from '../../utils/db'

export default defineEventHandler(async (event) => {
  const orgId = (event.context as any).sessao?.orgId
  if (!orgId) throw createError({ statusCode: 401, statusMessage: 'Faça login para continuar' })
  const eventId = String(getQuery(event).eventId ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) throw createError({ statusCode: 400, statusMessage: 'Evento inválido' })
  const ev = await q1(`SELECT id FROM events WHERE id = $1 AND org_id = $2`, [eventId, orgId])
  if (!ev) throw createError({ statusCode: 404, statusMessage: 'Evento não encontrado' })
  const candidatas = await q<{ uid: string; nome: string; code: string }>(
    `SELECT p.uid, c.nome, t.code
       FROM comanda_pulseiras p
       JOIN comanda_vinculos v ON v.pulseira_id = p.id AND v.fim_em IS NULL
       JOIN comandas c ON c.id = v.comanda_id AND c.situacao = 'aberta'
       JOIN tickets t ON t.id = c.ticket_id
      WHERE p.org_id = $1 AND NOT p.bloqueada AND NOT p.descartada
        AND t.event_id = $2 AND t.status = 'valido'`, [orgId, eventId])

  const pulseiras: { uid: string; nome: string }[] = []
  for (const cand of candidatas) {
    try {
      const ck: any = await event.$fetch('/api/checkin', {
        method: 'POST', body: { qr: cand.code, eventId, apenasConsultar: true },
      })
      if (ck?.ok) pulseiras.push({ uid: cand.uid, nome: cand.nome })
    } catch {
      // na dúvida fica de fora: sem internet, quem não está na lista chama o gerente
    }
  }
  return { geradaEm: new Date().toISOString(), pulseiras }
})
