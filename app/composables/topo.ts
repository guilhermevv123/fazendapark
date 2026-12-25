/**
 * Toda tela e todo passo começa do TOPO (24/12/2026, dono: "eu clico e já começa de baixo, tem
 * que começar de cima"). A página rolada lá embaixo (cardápio comprido, lista de contas) seguia
 * rolada quando o passo trocava. Espera a tela nova desenhar e só então sobe.
 */
import { nextTick, watch, type WatchSource } from 'vue'

export function irAoTopo() {
  if (typeof window === 'undefined') return
  nextTick(() => requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })))
}

/** sobe ao topo sempre que `fonte` mudar (o passo da tela) */
export function subirAoMudar(fonte: WatchSource<unknown> | WatchSource<unknown>[]) {
  watch(fonte as any, irAoTopo, { flush: 'post' })
}
