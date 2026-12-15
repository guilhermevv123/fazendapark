<script setup lang="ts">
/**
 * Histórico DESTA maquininha (15/12/2026). Mostra o que foi feito neste aparelho nos últimos
 * 7 dias (`GET /api/comandas/historico`): os dias numa fileira em cima, o resumo do dia
 * (contas abertas, pedidos, recebido) e a lista com filtro. O geral de todas fica no painel.
 *
 * Refeito no mesmo dia (o dono achou "bem simples"): antes os PEDIDOS nem apareciam, e cada
 * linha era só o texto cru do registro.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'

interface Item {
  quando: string; tipo: 'pedido' | 'pagamento' | 'conta' | 'outro'; titulo: string; detalhe: string
  valorCents: number | null; conta: number | null; cliente: string | null; riscado: boolean; semInternet?: boolean
}
interface Dia { dia: string; resumo: { contas: number; pedidos: number; pedidosCents: number; recebidoCents: number }; itens: Item[] }
const dias = ref<Dia[]>([])
const erro = ref('')
const carregando = ref(true)
const escolhido = ref('')
const filtro = ref<'tudo' | 'pedido' | 'pagamento' | 'conta'>('tudo')

async function carregar() {
  carregando.value = true
  try {
    // site de versão antiga (sem o resumo do dia) não pode deixar a tela em branco
    const vazio = { contas: 0, pedidos: 0, pedidosCents: 0, recebidoCents: 0 }
    dias.value = ((await chamar<any>('/api/comandas/historico', { query: { dias: 7 } })).dias ?? []).map((d: any) => ({
      dia: d.dia, resumo: d.resumo ?? vazio,
      itens: (d.itens ?? []).map((i: any) => ({ tipo: 'outro', titulo: i.descricao ?? 'Registro', detalhe: '', valorCents: null, conta: null, cliente: null, riscado: false, ...i })),
    }))
    if (!dias.value.some((d) => d.dia === escolhido.value)) escolhido.value = dias.value[0]?.dia ?? ''
    erro.value = ''
  } catch (e) { erro.value = mensagemDoErro(e) } finally { carregando.value = false }
}
onMounted(carregar)

const dia = computed(() => dias.value.find((d) => d.dia === escolhido.value) ?? null)
const lista = computed(() => (dia.value?.itens ?? []).filter((i) => filtro.value === 'tudo'
  || (filtro.value === 'conta' ? i.tipo === 'conta' || i.tipo === 'outro' : i.tipo === filtro.value)))
const FILTROS = [{ id: 'tudo', nome: 'Tudo' }, { id: 'pedido', nome: 'Pedidos' }, { id: 'pagamento', nome: 'Recebidos' }, { id: 'conta', nome: 'Contas' }] as const

const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
function nomeDoDia(d: string) {
  if (d === hoje) return 'Hoje'
  const [a, m, dd] = d.split('-').map(Number)
  const data = new Date(a!, m! - 1, dd)
  const ontem = new Date(); ontem.setDate(ontem.getDate() - 1)
  if (data.toDateString() === ontem.toDateString()) return 'Ontem'
  return data.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '')
}
const hora = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit' })
const COR: Record<string, string> = {
  pedido: 'bg-acao-claro text-acao', pagamento: 'bg-ok-claro text-ok', conta: 'bg-ink-100 text-ink-800', outro: 'bg-ink-100 text-ink-700',
}
const ICONE: Record<string, string> = {
  pedido: 'M4 6h16M4 12h16M4 18h10', pagamento: 'M3 7h18v10H3zM12 12a2 2 0 100-.01',
  conta: 'M12 5v14M5 12h14', outro: 'M12 8v4l3 2M12 3a9 9 0 100 18 9 9 0 000-18z',
}
</script>

<template>
  <section class="space-y-4" data-tela="historico">
    <div class="flex items-center justify-between gap-3">
      <p class="text-sm text-ink-600">O que esta maquininha fez nos últimos 7 dias.</p>
      <button type="button" class="btn-secundario min-h-[44px] shrink-0 px-4" :disabled="carregando" @click="carregar">
        {{ carregando ? 'Atualizando…' : 'Atualizar' }}
      </button>
    </div>

    <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>
    <p v-else-if="carregando && !dias.length" class="card p-6 text-center text-ink-600">Carregando…</p>
    <p v-else-if="!dias.length" class="card p-8 text-center text-ink-600">Nada feito nesta maquininha nos últimos 7 dias.</p>

    <template v-if="dia">
      <!-- os dias -->
      <div class="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" data-parte="dias">
        <button v-for="d in dias" :key="d.dia" type="button" class="min-h-[44px] shrink-0 rounded-card border px-4 text-sm font-semibold capitalize transition"
                :class="d.dia === escolhido ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800'" @click="escolhido = d.dia">
          {{ nomeDoDia(d.dia) }}
        </button>
      </div>

      <!-- o resumo do dia -->
      <div class="grid grid-cols-3 gap-3" data-parte="resumo">
        <div class="card px-3 py-4 text-center">
          <p class="titulo text-2xl font-bold tabular-nums">{{ dia.resumo.contas }}</p>
          <p class="mt-1 text-xs text-ink-600">{{ dia.resumo.contas === 1 ? 'conta aberta' : 'contas abertas' }}</p>
        </div>
        <div class="card px-3 py-4 text-center">
          <p class="titulo text-2xl font-bold tabular-nums">{{ dia.resumo.pedidos }}</p>
          <p class="mt-1 text-xs text-ink-600">{{ dia.resumo.pedidos === 1 ? 'pedido' : 'pedidos' }} · {{ reais(dia.resumo.pedidosCents) }}</p>
        </div>
        <div class="card px-3 py-4 text-center">
          <p class="titulo text-xl font-bold tabular-nums">{{ reais(dia.resumo.recebidoCents) }}</p>
          <p class="mt-1 text-xs text-ink-600">recebido</p>
        </div>
      </div>

      <!-- filtro -->
      <div class="grid grid-cols-4 rounded-card border border-linha bg-white p-1" data-parte="filtro">
        <button v-for="f in FILTROS" :key="f.id" type="button" class="min-h-[40px] rounded-card text-sm font-semibold transition"
                :class="filtro === f.id ? 'bg-acao text-white' : 'text-ink-700'" @click="filtro = f.id">{{ f.nome }}</button>
      </div>

      <p v-if="!lista.length" class="card p-6 text-center text-ink-600">Nada deste tipo neste dia.</p>
      <ul v-else class="card divide-y divide-linha overflow-hidden" data-parte="lista">
        <li v-for="(i, k) in lista" :key="k" class="flex items-start gap-3 px-4 py-3.5" :class="i.riscado ? 'opacity-60' : ''">
          <span class="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full" :class="COR[i.tipo]">
            <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE[i.tipo]" /></svg>
          </span>
          <span class="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span class="flex items-baseline justify-between gap-3">
              <span class="font-semibold text-ink-900" :class="i.riscado ? 'line-through' : ''">{{ i.titulo }}</span>
              <span v-if="i.valorCents !== null" class="shrink-0 font-semibold tabular-nums" :class="i.riscado ? 'line-through' : ''">{{ reais(i.valorCents) }}</span>
            </span>
            <span v-if="i.detalhe" class="mt-0.5 block text-sm leading-snug text-ink-700">{{ i.detalhe }}</span>
            <span class="mt-1 block text-xs text-ink-600">
              {{ hora(i.quando) }}<template v-if="i.conta"> · Conta nº {{ i.conta }}</template><template v-if="i.cliente"> · {{ i.cliente }}</template>
              <template v-if="i.semInternet"> · feito sem internet</template>
            </span>
          </span>
        </li>
      </ul>
    </template>
  </section>
</template>
