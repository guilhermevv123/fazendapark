// @vitest-environment happy-dom
/**
 * 20/12/2026 (dono: "tem vez que encosto o cartão e não acontece nada"): leitura que chegava com a
 * tela ocupada era jogada fora calada. Agora fica guardada e é entregue quando a tela libera.
 */
import { describe, expect, it } from 'vitest'
import { createApp, defineComponent, nextTick, ref } from 'vue'
import { EVENTO_DA_PULSEIRA, useLeitorDePulseira } from './comandaLeitor'

function montar(livre: boolean) {
  const lidas: string[] = []
  const ativo = ref(livre)
  const el = document.createElement('div')
  const app = createApp(defineComponent({
    setup() { useLeitorDePulseira((u) => lidas.push(u), ativo); return () => null },
  }))
  app.mount(el)
  const encostar = (uid: string) => window.dispatchEvent(new CustomEvent(EVENTO_DA_PULSEIRA, { detail: { uid } }))
  return { lidas, ativo, encostar, desmontar: () => app.unmount() }
}

describe('leitor de pulseira: nenhuma leitura some', () => {
  it('tela ocupada guarda a leitura e entrega quando libera', async () => {
    const t = montar(false)
    t.encostar('0110264695')
    expect(t.lidas).toEqual([])
    t.ativo.value = true
    await nextTick()
    expect(t.lidas).toEqual(['0110264695'])
    t.desmontar()
  })
  it('tela livre entrega na hora; a mesma encostada tremida não conta duas vezes', () => {
    const t = montar(true)
    t.encostar('0110264695')
    t.encostar('0110264695')
    expect(t.lidas).toEqual(['0110264695'])
    t.encostar('0220000001')
    expect(t.lidas).toEqual(['0110264695', '0220000001'])
    t.desmontar()
  })
  it('leitura guardada velha (mais de 4 s) não aparece do nada', async () => {
    const t = montar(false)
    const agora = Date.now
    t.encostar('0110264695')
    Date.now = () => agora() + 5000
    t.ativo.value = true
    await nextTick()
    Date.now = agora
    expect(t.lidas).toEqual([])
    t.desmontar()
  })
})
