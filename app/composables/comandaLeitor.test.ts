import { describe, expect, it } from 'vitest'
import { caractereDaTecla, leituraDoLeitor } from './comandaLeitor'

describe('caractereDaTecla', () => {
  it('usa a tecla quando vem certa', () => {
    expect(caractereDaTecla({ key: '7', code: 'Digit7', keyCode: 55 })).toBe('7')
    expect(caractereDaTecla({ key: '-', code: 'Minus', keyCode: 189 })).toBeNull()
  })
  it('WebView antigo: "Unidentified" cai no code ou no keyCode', () => {
    expect(caractereDaTecla({ key: 'Unidentified', code: 'Numpad3', keyCode: 0 })).toBe('3')
    expect(caractereDaTecla({ key: 'Unidentified', code: '', keyCode: 52 })).toBe('4')
    expect(caractereDaTecla({ key: 'Unidentified', code: '', keyCode: 101 })).toBe('5')
    expect(caractereDaTecla({ key: 'Unidentified', code: '', keyCode: 229 })).toBeNull()
  })
})

describe('leituraDoLeitor', () => {
  const rapido = (txt: string, passo = 20) => [...txt].map((tecla, i) => ({ tecla, em: i * passo }))
  it('leitor (rápido, 10 dígitos) vale', () => {
    expect(leituraDoLeitor(rapido('0110264695'), 9 * 20 + 10)).toBe('0110264695')
  })
  it('leitor um pouco mais lento (70 ms entre teclas) ainda vale', () => {
    expect(leituraDoLeitor(rapido('0110264695', 70), 9 * 70 + 30)).toBe('0110264695')
  })
  it('pessoa digitando não vale', () => {
    expect(leituraDoLeitor(rapido('0110264695', 200), 9 * 200 + 50)).toBeNull()
  })
})
