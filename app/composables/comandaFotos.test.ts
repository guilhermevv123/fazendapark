import { describe, expect, it } from 'vitest'
import { fotoPronta } from './comandaFotos'

describe('foto automática pelo nome', () => {
  it('cocada não pega a foto da coca (20/12/2026)', () => {
    expect(fotoPronta('COCADA BRANCA')).toBeNull()
    expect(fotoPronta('Coca-Cola lata')).toBe('/comandas/fotos/refrigerante-lata.webp')
    expect(fotoPronta('COCA')).toBe('/comandas/fotos/refrigerante-lata.webp')
  })
  it('começo de palavra só onde a lista pede (*)', () => {
    expect(fotoPronta('REFRIGERANTE LATA / UVA')).toBe('/comandas/fotos/refrigerante-lata.webp')
    expect(fotoPronta('Espetinho de carne')).toBe('/comandas/fotos/espetinho.webp')
    expect(fotoPronta('X-Bacon')).toBe('/comandas/fotos/hamburguer.webp')
  })
  it('plural e acento continuam valendo', () => {
    expect(fotoPronta('BOIAS')).toBe('/comandas/fotos/boia.webp')
    expect(fotoPronta('PICOLÉ R$ 5')).toBe('/comandas/fotos/picole.webp')
    expect(fotoPronta('ÁGUA DE COCO')).toBe('/comandas/fotos/agua-de-coco.webp')
    expect(fotoPronta('CACHAÇA (DOSE)')).toBe('/comandas/fotos/cachaca.webp')
  })
})
