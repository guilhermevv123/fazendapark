import { describe, it, expect } from 'vitest'
import { valorPorPeso, pesoTexto } from './comandas'

describe('refeição ao peso', () => {
  it('calcula preço do kg × gramas, arredondado no centavo', () => {
    expect(valorPorPeso(6990, 452)).toBe(3159) // R$ 69,90/kg × 0,452 kg = R$ 31,59
    expect(valorPorPeso(5990, 1000)).toBe(5990)
    expect(valorPorPeso(4999, 1)).toBe(5)
  })
  it('mostra o peso em kg com vírgula', () => {
    expect(pesoTexto(452)).toBe('0,452 kg')
    expect(pesoTexto(1250)).toBe('1,250 kg')
  })
})
