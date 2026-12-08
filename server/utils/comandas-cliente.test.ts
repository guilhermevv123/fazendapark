import { describe, expect, it } from 'vitest'
import { cpfValido, idadeEm, nascimentoLimpo } from './comandas'

describe('dados de quem abre a conta (060)', () => {
  it('CPF: aceita com ou sem pontuação, recusa dígito errado e número repetido', () => {
    expect(cpfValido('529.982.247-25')).toBe('52998224725')
    expect(cpfValido('52998224725')).toBe('52998224725')
    expect(cpfValido('529.982.247-26')).toBeNull()
    expect(cpfValido('111.111.111-11')).toBeNull()
    expect(cpfValido('')).toBeNull()
  })
  it('nascimento: dia/mês/ano, só números ou ISO; recusa data que não existe ou no futuro', () => {
    expect(nascimentoLimpo('25/03/1990')).toBe('1990-03-25')
    expect(nascimentoLimpo('25031990')).toBe('1990-03-25')
    expect(nascimentoLimpo('1990-03-25')).toBe('1990-03-25')
    expect(nascimentoLimpo('31/02/2000')).toBeNull()
    expect(nascimentoLimpo('01/01/2999')).toBeNull()
    expect(nascimentoLimpo('01/01/1800')).toBeNull()
  })
  it('idade: conta só aniversário já feito', () => {
    expect(idadeEm('2008-12-09', '2026-12-08')).toBe(17)
    expect(idadeEm('2008-12-08', '2026-12-08')).toBe(18)
    expect(idadeEm('1990-03-25', '2026-12-08')).toBe(36)
  })
})
