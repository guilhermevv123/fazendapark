import { describe, expect, it } from 'vitest'
import { precificar } from './dinheiro'
import { faceDoTotalNoBalcao, totalNoSite, totalPresencial } from './preco-presencial'

/* 20/12/2026, dono: "de maneira presencial é outro valor, é R$ 10 mais caro". */
describe('preço do ingresso na maquininha', () => {
  const DEZ = 1000

  it('lote sem tipo: site + R$ 10 (taxa absorvida)', () => {
    expect(totalNoSite(5000, null, 1000, 'absorver')).toBe(5000)
    expect(totalPresencial(5000, null, 1000, 'absorver', DEZ)).toBe(6000)
  })

  it('lote sem tipo: site com taxa repassada + R$ 10', () => {
    // R$ 50 + 10% de taxa = R$ 55 no site → R$ 65 na maquininha
    expect(totalNoSite(5000, null, 1000, 'repassar')).toBe(5500)
    expect(totalPresencial(5000, null, 1000, 'repassar', DEZ)).toBe(6500)
  })

  it('meia (50%) é a metade do preço presencial da inteira', () => {
    const meia = { descontoBps: 5000, precoProprioCents: null }
    expect(totalNoSite(5000, meia, 0, 'absorver')).toBe(2500)
    expect(totalPresencial(5000, meia, 0, 'absorver', DEZ)).toBe(3000)
  })

  it('tipo com preço próprio (VIP): preço dele no site + R$ 10', () => {
    const vip = { descontoBps: 0, precoProprioCents: 8000 }
    expect(totalPresencial(5000, vip, 0, 'absorver', DEZ)).toBe(9000)
  })

  it('tipo de graça continua de graça', () => {
    expect(totalPresencial(5000, { descontoBps: 10_000, precoProprioCents: null }, 0, 'absorver', DEZ)).toBe(0)
  })

  it('acréscimo zero ou inválido não muda nada', () => {
    expect(totalPresencial(5000, null, 0, 'absorver', 0)).toBe(5000)
    expect(totalPresencial(5000, null, 0, 'absorver', -500)).toBe(5000)
  })

  it('acréscimo editado no painel (R$ 15) vale', () => {
    expect(totalPresencial(5000, null, 0, 'absorver', 1500)).toBe(6500)
  })

  it('a face do pedido no balcão fecha exatamente no total presencial', () => {
    for (const [total, bps] of [[6500, 1000], [6000, 0], [3333, 750], [10_001, 999]] as const) {
      expect(faceDoTotalNoBalcao(total, bps, 'absorver')).toBe(total)
      const face = faceDoTotalNoBalcao(total, bps, 'repassar')
      expect(Math.abs(precificar(face, bps, 'repassar').totalCents - total)).toBeLessThanOrEqual(1)
    }
  })
})
