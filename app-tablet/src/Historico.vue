<script setup lang="ts">
/**
 * Histórico DESTA maquininha (15/12/2026): substituiu "Contas de hoje" no menu de quem só abre
 * conta ou só lança pedido. Mostra, dia a dia, o que foi feito neste aparelho
 * (`GET /api/comandas/historico`). O geral de todas as maquininhas fica no painel.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'

interface Item { quando: string; quem: string | null; acao: string; descricao: string; conta: number | null; cliente: string | null }
const dias = ref<{ dia: string; itens: Item[] }[]>([])
const erro = ref('')
const carregando = ref(true)
const aberto = ref('')

async function carregar() {
  carregando.value = true
  try {
    dias.value = (await chamar<any>('/api/comandas/historico', { query: { dias: 7 } })).dias
    aberto.value = dias.value[0]?.dia ?? ''
    erro.value = ''
  } catch (e) { erro.value = mensagemDoErro(e) } finally { carregando.value = false }
}
onMounted(carregar)

const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
function nomeDoDia(d: string) {
  if (d === hoje) return 'Hoje'
  const [a, m, dd] = d.split('-').map(Number)
  const data = new Date(a, m - 1, dd)
  const ontem = new Date(); ontem.setDate(ontem.getDate() - 1)
  if (data.toDateString() === ontem.toDateString()) return 'Ontem'
  return data.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })
}
const hora = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit' })
const ICONE: Record<string, string> = { abrir: '🟢', pedido: '🧾', pagamento: '💵', fechar: '✅', desfazer_pedido: '↩️', cancelar_item: '↩️', trocar_pulseira: '🔁', pulseira_cadastrada: '🏷️' }
</script>

<template>
  <section class="space-y-3">
    <div class="flex items-center justify-between gap-3">
      <div>
        <h2 class="titulo text-2xl font-bold">Histórico</h2>
        <p class="text-sm text-ink-600">O que foi feito nesta maquininha nos últimos 7 dias.</p>
      </div>
      <button type="button" class="btn-secundario min-h-[44px] px-4" :disabled="carregando" @click="carregar">Atualizar</button>
    </div>

    <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>
    <p v-else-if="carregando && !dias.length" class="card p-6 text-center text-ink-600">Carregando…</p>
    <p v-else-if="!dias.length" class="card p-6 text-center text-ink-600">Nada feito nesta maquininha ainda.</p>

    <div v-for="d in dias" :key="d.dia" class="card overflow-hidden">
      <button type="button" class="flex min-h-[56px] w-full items-center justify-between gap-3 px-4 text-left"
              @click="aberto = aberto === d.dia ? '' : d.dia">
        <span class="titulo text-lg font-semibold capitalize">{{ nomeDoDia(d.dia) }}</span>
        <span class="text-sm text-ink-600">{{ d.itens.length }} {{ d.itens.length === 1 ? 'registro' : 'registros' }} {{ aberto === d.dia ? '▲' : '▼' }}</span>
      </button>
      <ul v-if="aberto === d.dia" class="divide-y divide-linha border-t border-linha">
        <li v-for="(i, k) in d.itens" :key="k" class="flex gap-3 px-4 py-3">
          <span class="w-12 shrink-0 pt-0.5 text-sm font-semibold text-ink-700">{{ hora(i.quando) }}</span>
          <span class="shrink-0" aria-hidden="true">{{ ICONE[i.acao] ?? '•' }}</span>
          <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span class="block text-[15px] text-ink-900">{{ i.descricao }}</span>
            <span class="block text-xs text-ink-600">
              <template v-if="i.conta">Conta nº {{ i.conta }}<template v-if="i.cliente"> · {{ i.cliente }}</template> · </template>{{ i.quem }}
            </span>
          </span>
        </li>
      </ul>
    </div>
  </section>
</template>
