/**
 * Preço do ingresso comprado na maquininha (20/12/2026, pedido do dono: "de maneira presencial é
 * outro valor, é R$ 10 mais caro").
 *
 * Presencial = o que o cliente pagaria no SITE + o acréscimo da configuração das comandas
 * (`comanda_config.acrescimo_presencial_cents`, R$ 10 de padrão).
 *
 * Meia-entrada por desconto (50%): a meia é sobre o preço presencial da inteira, não sobre o do
 * site — a lei manda a meia ser metade do que está sendo cobrado ali. Tipo com preço próprio
 * (VIP, Black…) e lote sem tipo: preço do site + acréscimo. Tipo de graça continua de graça.
 *
 * A face que vai pro pedido sai do total, com a taxa do BALCÃO (`fee_mode_pos`): no modo
 * "absorver" a face é o próprio total; no "repassar" é a face que, com a taxa por cima, dá o total.
 */
import { arredonda, faceDoTipo, faceParaTotal, precificar, type ModoTaxa } from './dinheiro'

export interface TipoParaPreco { descontoBps: number; precoProprioCents: number | null }

/** O que o cliente paga no site por um lote (ou por um tipo dele). */
export function totalNoSite(faceLoteCents: number, tipo: TipoParaPreco | null, feeBps: number, modoSite: ModoTaxa): number {
  const face = tipo ? faceDoTipo(faceLoteCents, tipo.descontoBps, feeBps, modoSite, tipo.precoProprioCents) : faceLoteCents
  return precificar(face, feeBps, modoSite).totalCents
}

/** O que o cliente paga na maquininha: site + acréscimo (a meia é a metade do presencial). */
export function totalPresencial(
  faceLoteCents: number, tipo: TipoParaPreco | null, feeBps: number, modoSite: ModoTaxa, acrescimoCents: number,
): number {
  const acrescimo = Math.max(0, Math.trunc(acrescimoCents || 0))
  if (tipo && tipo.precoProprioCents == null && tipo.descontoBps > 0) {
    if (tipo.descontoBps >= 10_000) return 0
    const inteira = precificar(faceLoteCents, feeBps, modoSite).totalCents + acrescimo
    return arredonda(inteira * (10_000 - tipo.descontoBps), 10_000)
  }
  return totalNoSite(faceLoteCents, tipo, feeBps, modoSite) + acrescimo
}

/** A face que, com a taxa do balcão por cima (ou não), dá esse total. */
export function faceDoTotalNoBalcao(totalCents: number, feeBps: number, modoBalcao: ModoTaxa): number {
  return faceParaTotal(totalCents, feeBps, modoBalcao).faceCents
}
