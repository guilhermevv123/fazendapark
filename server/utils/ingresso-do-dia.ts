/**
 * REGRA do ingresso presencial (24/12/2026, dono: "se amanhã é sexta, deve aparecer somente o
 * daquele dia e não deve aparecer combo"; "isso é regra").
 *
 * Na venda presencial (Comprar ingresso, nas comandas):
 *   - combo nunca aparece;
 *   - lote com dia da semana no nome ("ENTRADA INDIVIDUAL SEXTA-FEIRA") só aparece nesse dia
 *     (dia de Vitória da Conquista); lote sem dia no nome aparece sempre.
 * Puro, pra teste.
 */
const DIAS: [number, RegExp][] = [
  [0, /\bdomingo\b/], [1, /\bsegunda\b/], [2, /\bterca\b/], [3, /\bquarta\b/],
  [4, /\bquinta\b/], [5, /\bsexta\b/], [6, /\bsabado\b/],
]
const limpo = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** dia da semana (0 = domingo) em America/Bahia */
export function diaDaSemanaNoParque(agora = new Date()): number {
  const nome = agora.toLocaleDateString('en-US', { timeZone: 'America/Bahia', weekday: 'short' })
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(nome)
}

/** null = pode vender hoje; texto = por que não */
export function porQueNaoVendeHoje(nomeDoLote: string, agora = new Date()): string | null {
  const n = limpo(nomeDoLote)
  if (/\bcombo/.test(n)) return 'Combo não é vendido na hora.'
  const dias = DIAS.filter(([, re]) => re.test(n)).map(([d]) => d)
  if (dias.length && !dias.includes(diaDaSemanaNoParque(agora))) return 'Este ingresso é de outro dia.'
  return null
}
