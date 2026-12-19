<script setup lang="ts">
/**
 * Histórico DESTA maquininha (15/12/2026). Mostra o que foi feito neste aparelho nos últimos
 * 7 dias (`GET /api/comandas/historico`): os dias numa fileira em cima, o resumo do dia
 * (contas abertas, pedidos, recebido) e a lista com filtro. O geral de todas fica no painel.
 *
 * Refeito no mesmo dia (o dono achou "bem simples"): antes os PEDIDOS nem apareciam, e cada
 * linha era só o texto cru do registro.
 *
 * 19/12/2026: filtro por data (Hoje, Ontem, 7 dias, 30 dias ou as datas que quiser) e "Todos os
 * dias" junta o período inteiro numa lista só. Abre em Hoje.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'

interface Item {
  quando: string; tipo: 'pedido' | 'pagamento' | 'conta' | 'outro'; titulo: string; detalhe: string
  valorCents: number | null; conta: number | null; cliente: string | null; riscado: boolean; semInternet?: boolean
  linhas?: { qtd: number; nome: string; valorCents: number }[]
}
interface Dia { dia: string; resumo: { contas: number; pedidos: number; pedidosCents: number; recebidoCents: number }; itens: Item[] }
const dias = ref<Dia[]>([])
const erro = ref('')
const carregando = ref(true)
const escolhido = ref('')
const TODOS = 'todos'
const filtro = ref<'tudo' | 'pedido' | 'pagamento' | 'conta'>('tudo')

const diaDe = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
const hoje = diaDe(new Date())
const diasAtras = (n: number) => diaDe(new Date(Date.now() - n * 86400000))
type Periodo = 'hoje' | 'ontem' | '7' | '30' | 'datas'
const PERIODOS: { id: Periodo; nome: string }[] = [
  { id: 'hoje', nome: 'Hoje' }, { id: 'ontem', nome: 'Ontem' }, { id: '7', nome: '7 dias' },
  { id: '30', nome: '30 dias' }, { id: 'datas', nome: 'Escolher data' },
]
const periodo = ref<Periodo>('hoje')
const de = ref(hoje)
const ate = ref(hoje)
function escolherPeriodo(p: Periodo) {
  periodo.value = p
  if (p === 'hoje') { de.value = hoje; ate.value = hoje }
  else if (p === 'ontem') { de.value = diasAtras(1); ate.value = diasAtras(1) }
  else if (p === '7') { de.value = diasAtras(6); ate.value = hoje }
  else if (p === '30') { de.value = diasAtras(29); ate.value = hoje }
  if (p !== 'datas') carregar()
}
function aplicarDatas() {
  if (!de.value) return
  if (!ate.value || ate.value < de.value) ate.value = de.value
  carregar()
}
const umDiaSo = computed(() => de.value === ate.value)
const textoDoPeriodo = computed(() => {
  const f = (d: string) => d.split('-').reverse().join('/')
  return umDiaSo.value ? (de.value === hoje ? 'hoje' : `em ${f(de.value)}`) : `de ${f(de.value)} a ${f(ate.value)}`
})

async function carregar() {
  carregando.value = true
  try {
    // site de versão antiga (sem o resumo do dia) não pode deixar a tela em branco
    const vazio = { contas: 0, pedidos: 0, pedidosCents: 0, recebidoCents: 0 }
    dias.value = ((await chamar<any>('/api/comandas/historico', { query: { de: de.value, ate: ate.value } })).dias ?? []).map((d: any) => ({
      dia: d.dia, resumo: d.resumo ?? vazio,
      itens: (d.itens ?? []).map((i: any) => ({ tipo: 'outro', titulo: i.descricao ?? 'Registro', detalhe: '', valorCents: null, conta: null, cliente: null, riscado: false, ...i })),
    }))
    // um dia só: mostra ele; período: abre em "Todos os dias"
    if (dias.value.length <= 1) escolhido.value = dias.value[0]?.dia ?? ''
    else if (escolhido.value !== TODOS && !dias.value.some((d) => d.dia === escolhido.value)) escolhido.value = TODOS
    erro.value = ''
  } catch (e) { erro.value = mensagemDoErro(e) } finally { carregando.value = false }
}
onMounted(carregar)

/** 19/12/2026: tocar num pedido abre o detalhe, com Imprimir (APK 1.19+) */
const temImpressora = ref(false)
onMounted(() => { temImpressora.value = mostrarImprimir() })
const aberto = ref<Item | null>(null)
const imprimindo = ref(false)
async function imprimir(i: Item) {
  imprimindo.value = true
  erro.value = ''
  try {
    await imprimirVia({
      titulo: 'Via do pedido', conta: i.conta, cliente: i.cliente, quando: i.quando,
      linhas: i.linhas?.length ? i.linhas : [{ qtd: 1, nome: i.detalhe || i.titulo, valorCents: i.valorCents ?? 0 }],
      totalRotulo: 'Total do pedido', totalCents: i.valorCents ?? 0,
    })
  } catch (e) { erro.value = mensagemDoErro(e) } finally { imprimindo.value = false }
}

/** o dia escolhido, ou o período inteiro somado ("Todos os dias") */
const dia = computed<Dia | null>(() => {
  if (escolhido.value !== TODOS) return dias.value.find((d) => d.dia === escolhido.value) ?? null
  if (!dias.value.length) return null
  const resumo = { contas: 0, pedidos: 0, pedidosCents: 0, recebidoCents: 0 }
  for (const d of dias.value) {
    resumo.contas += d.resumo.contas; resumo.pedidos += d.resumo.pedidos
    resumo.pedidosCents += d.resumo.pedidosCents; resumo.recebidoCents += d.resumo.recebidoCents
  }
  return { dia: TODOS, resumo, itens: dias.value.flatMap((d) => d.itens) }
})
const lista = computed(() => (dia.value?.itens ?? []).filter((i) => filtro.value === 'tudo'
  || (filtro.value === 'conta' ? i.tipo === 'conta' || i.tipo === 'outro' : i.tipo === filtro.value)))
const FILTROS = [{ id: 'tudo', nome: 'Tudo' }, { id: 'pedido', nome: 'Pedidos' }, { id: 'pagamento', nome: 'Recebidos' }, { id: 'conta', nome: 'Contas' }] as const

function nomeDoDia(d: string) {
  if (d === hoje) return 'Hoje'
  const [a, m, dd] = d.split('-').map(Number)
  const data = new Date(a!, m! - 1, dd)
  const ontem = new Date(); ontem.setDate(ontem.getDate() - 1)
  if (data.toDateString() === ontem.toDateString()) return 'Ontem'
  return data.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }).replace('.', '')
}
const hora = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit' })
/** em "Todos os dias" a linha mostra também a data */
const dataCurta = (d: string) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit' })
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
      <p class="text-sm text-ink-600">O que esta maquininha fez {{ textoDoPeriodo }}.</p>
      <button type="button" class="btn-secundario min-h-[44px] shrink-0 px-4" :disabled="carregando" @click="carregar">
        {{ carregando ? 'Atualizando…' : 'Atualizar' }}
      </button>
    </div>

    <!-- o período -->
    <!-- 4 períodos numa linha + "Escolher data" embaixo: tudo cabe nos 360 px sem arrastar pro lado -->
    <div class="grid grid-cols-4 gap-2" data-parte="periodo">
      <button v-for="p in PERIODOS" :key="p.id" type="button" class="min-h-[44px] rounded-card border px-1 text-sm font-semibold transition"
              :class="[periodo === p.id ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800', p.id === 'datas' ? 'col-span-4' : '']" @click="escolherPeriodo(p.id)">
        {{ p.nome }}
      </button>
    </div>
    <div v-if="periodo === 'datas'" class="card flex flex-wrap items-end gap-3 p-3" data-parte="datas">
      <label class="min-w-[8.5rem] flex-1 text-sm text-ink-700">De
        <input v-model="de" type="date" :max="hoje" class="campo mt-1 min-h-[44px] w-full">
      </label>
      <label class="min-w-[8.5rem] flex-1 text-sm text-ink-700">Até
        <input v-model="ate" type="date" :min="de" :max="hoje" class="campo mt-1 min-h-[44px] w-full">
      </label>
      <button type="button" class="btn-primario min-h-[44px] px-5" :disabled="carregando" @click="aplicarDatas">Ver</button>
    </div>

    <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>
    <p v-else-if="carregando && !dias.length" class="card p-6 text-center text-ink-600">Carregando…</p>
    <p v-else-if="!dias.length" class="card p-8 text-center text-ink-600">Nada feito nesta maquininha {{ textoDoPeriodo }}.</p>

    <template v-if="dia">
      <!-- os dias -->
      <div v-if="dias.length > 1" class="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" data-parte="dias">
        <button type="button" class="min-h-[44px] shrink-0 rounded-card border px-4 text-sm font-semibold transition"
                :class="escolhido === TODOS ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800'" @click="escolhido = TODOS">
          Todos os dias
        </button>
        <button v-for="d in dias" :key="d.dia" type="button" class="min-h-[44px] shrink-0 rounded-card border px-4 text-sm font-semibold capitalize transition"
                :class="d.dia === escolhido ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800'" @click="escolhido = d.dia">
          {{ nomeDoDia(d.dia) }}
        </button>
      </div>

      <!-- o resumo do dia -->
      <!-- contas e pedidos lado a lado; o recebido (valor que pode ser grande) ganha a linha inteira -->
      <div class="grid grid-cols-2 gap-3" data-parte="resumo">
        <div class="card px-3 py-4 text-center">
          <p class="titulo text-2xl font-bold tabular-nums">{{ dia.resumo.contas }}</p>
          <p class="mt-1 text-xs text-ink-600">{{ dia.resumo.contas === 1 ? 'conta aberta' : 'contas abertas' }}</p>
        </div>
        <div class="card px-3 py-4 text-center">
          <p class="titulo text-2xl font-bold tabular-nums">{{ dia.resumo.pedidos }}</p>
          <p class="mt-1 text-xs text-ink-600">{{ dia.resumo.pedidos === 1 ? 'pedido' : 'pedidos' }} · <span class="valor-inteiro">{{ reais(dia.resumo.pedidosCents) }}</span></p>
        </div>
        <div class="card col-span-2 flex items-baseline justify-between gap-3 px-4 py-3">
          <p class="text-sm text-ink-600">Recebido</p>
          <p class="titulo text-2xl font-bold tabular-nums">{{ reais(dia.resumo.recebidoCents) }}</p>
        </div>
      </div>

      <!-- filtro -->
      <div class="grid grid-cols-4 rounded-card border border-linha bg-white p-1" data-parte="filtro">
        <button v-for="f in FILTROS" :key="f.id" type="button" class="min-h-[40px] rounded-card text-sm font-semibold transition"
                :class="filtro === f.id ? 'bg-acao text-white' : 'text-ink-700'" @click="filtro = f.id">{{ f.nome }}</button>
      </div>

      <p v-if="!lista.length" class="card p-6 text-center text-ink-600">Nada deste tipo neste dia.</p>
      <ul v-else class="card divide-y divide-linha overflow-hidden" data-parte="lista">
        <li v-for="(i, k) in lista" :key="k" class="flex items-start gap-3 px-4 py-3.5" :class="[i.riscado ? 'opacity-60' : '', i.tipo === 'pedido' ? 'cursor-pointer active:bg-ink-100' : '']"
            @click="i.tipo === 'pedido' ? (aberto = i) : null">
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
              <template v-if="escolhido === TODOS">{{ dataCurta(i.quando) }} · </template>{{ hora(i.quando) }}<template v-if="i.conta"> · Conta nº {{ i.conta }}</template><template v-if="i.cliente"> · {{ i.cliente }}</template>
              <template v-if="i.semInternet"> · feito sem internet</template>
            </span>
          </span>
        </li>
      </ul>
    </template>

    <!-- detalhe do pedido -->
    <div v-if="aberto" class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3" data-parte="detalhe" @click.self="aberto = null">
      <div class="card w-full max-w-md space-y-3 p-5">
        <div>
          <p class="titulo text-xl font-bold">Pedido · <span class="valor-inteiro">{{ reais(aberto.valorCents ?? 0) }}</span></p>
          <p class="text-sm text-ink-600">{{ dataCurta(aberto.quando) }} · {{ hora(aberto.quando) }}<template v-if="aberto.conta"> · Conta nº {{ aberto.conta }}</template><template v-if="aberto.cliente"> · {{ aberto.cliente }}</template></p>
        </div>
        <ul v-if="aberto.linhas?.length" class="divide-y divide-linha">
          <li v-for="(l, k) in aberto.linhas" :key="k" class="flex justify-between gap-3 py-2">
            <span>{{ l.qtd }}× {{ l.nome }}</span><span class="font-semibold tabular-nums">{{ reais(l.valorCents) }}</span>
          </li>
        </ul>
        <p v-else class="text-sm text-ink-700">{{ aberto.detalhe }}</p>
        <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>
        <a v-if="erro && erro.includes('conquistapark.com.br/app')" href="https://www.conquistapark.com.br/app" class="btn-primario flex min-h-[52px] w-full items-center justify-center">Baixar o app novo</a>
        <div class="grid gap-2" :class="temImpressora ? 'grid-cols-2' : ''">
          <button type="button" class="btn-secundario min-h-[52px]" @click="aberto = null">Fechar</button>
          <button v-if="temImpressora" type="button" data-acao="imprimir-pedido" class="btn-primario min-h-[52px]" :disabled="imprimindo" @click="imprimir(aberto)">
            {{ imprimindo ? 'Imprimindo…' : 'Imprimir' }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
