<script setup lang="ts">
/*
 * 20/12/2026 (dono): ao imprimir, aparece "Imprimindo…" com a rodinha na tela inteira até o papel
 * parar de sair; depois some sozinho e a tela volta ao normal. Vale pra qualquer via (extrato,
 * comprovante, pedido do histórico, teste da impressora).
 */
import { impressoraOcupada } from '~/composables/impressora'
</script>

<template>
  <RouterView />
  <div v-if="impressoraOcupada" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" data-aviso="imprimindo" role="status" aria-live="polite">
    <div class="flex flex-col items-center gap-4 rounded-lg bg-white px-8 py-7 shadow-lg">
      <span class="h-12 w-12 animate-spin rounded-full border-4 border-ink-200 border-t-ink-900" aria-hidden="true" />
      <span class="text-lg font-bold text-ink-900">Imprimindo…</span>
      <span class="text-sm text-ink-600">Espere o papel terminar de sair.</span>
    </div>
  </div>
</template>
