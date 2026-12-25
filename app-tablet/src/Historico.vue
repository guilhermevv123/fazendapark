<script setup lang="ts">
/**
 * Histórico DESTA maquininha (15/12/2026). Mostra o que foi feito neste aparelho
 * (`GET /api/comandas/historico`). O geral de todas fica no painel.
 *
 * Refeito no mesmo dia (o dono achou "bem simples"): antes os PEDIDOS nem apareciam, e cada
 * linha era só o texto cru do registro.
 *
 * 19/12/2026: filtro por data (Hoje, Ontem, 7 dias, 30 dias ou as datas que quiser). Abre em Hoje.
 *
 * 24/12/2026 (dono: "muito bagunçado, deixa mais organizado e simples"): períodos numa fileira só,
 * o resumo num cartão só (vendido · recebido · contas), a lista separada por dia, e cada linha
 * sempre no mesmo desenho: ícone do tipo, título curto ("Pedido · Bar Drinks"), valor à direita,
 * cliente e conta embaixo com a hora à direita, e no máximo uma linha cinza de detalhe.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'

interface Item {
  quando: string; tipo: 'pedido' | 'pagamento' | 'conta' | 'outro'; titulo: string; detalhe: string
  valorCents: number | null; conta: number | null; cliente: string | null; riscado: boolean; semInternet?: boolean
  linhas?: { qtd: number; nome: string; valorCents: number }[]
  /** 24/12/2026: o servidor novo manda separados (o antigo só no texto) */
  ponto?: string | null; acao?: string
}
interface Dia { dia: string; resumo: { contas: number; pedidos: number; pedidosCents: number; recebidoCents: number }; itens: Item[] }
const dias = ref<Dia[]>([])
const erro = ref('')
const carregando = ref(true)
const filtro = ref<'tudo' | 'pedido' | 'pagamento' | 'conta'>('tudo')

const diaDe = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'America/Bahia' })
const hoje = diaDe(new Date())
const diasAtras = (n: number) => diaDe(new Date(Date.now() - n * 86400000))
type Periodo = 'hoje' | 'ontem' | '7' | '30' | 'datas'
const PERIODOS: { id: Periodo; nome: string }[] = [
  { id: 'hoje', nome: 'Hoje' }, { id: 'ontem', nome: 'Ontem' }, { id: '7', nome: '7 dias' },
  { id: '30', nome: '30 dias' }, { id: 'datas', nome: 'Data' },
]
const periodo = ref<Periodo>('hoje')
const de = ref(hoje)
const ate = ref(hoje)
function escolherPeriodo(p: Periodo) {
  periodo.value = p
  if (p === 'datas') return
  if (p === 'hoje') { de.value = hoje; ate.value = hoje }
  else if (p === 'ontem') { de.value = diasAtras(1); ate.value = diasAtras(1) }
  else if (p === '7') { de.value = diasAtras(6); ate.value = hoje }
  else if (p === '30') { de.value = diasAtras(29); ate.value = hoje }
  carregar()
}
function aplicarDatas() {
  if (!de.value) return
  if (!ate.value || ate.value < de.value) ate.value = de.value
  carregar()
}
const textoDoPeriodo = computed(() => {
  const f = (d: string) => d.split('-').reverse().join('/')
  return de.value === ate.value ? (de.value === hoje ? 'hoje' : `em ${f(de.value)}`) : `de ${f(de.value)} a ${f(ate.value)}`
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
    erro.value = ''
  } catch (e) { erro.value = mensagemDoErro(e) } finally { carregando.value = false }
}
onMounted(carregar)
let laco: ReturnType<typeof setInterval> | undefined
onMounted(() => { laco = setInterval(() => { if (periodo.value === 'hoje' && !aberto.value) carregar() }, 30_000) })
onBeforeUnmount(() => clearInterval(laco))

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

/** o período inteiro somado */
const resumo = computed(() => {
  const r = { contas: 0, pedidos: 0, pedidosCents: 0, recebidoCents: 0 }
  for (const d of dias.value) {
    r.contas += d.resumo.contas; r.pedidos += d.resumo.pedidos
    r.pedidosCents += d.resumo.pedidosCents; r.recebidoCents += d.resumo.recebidoCents
  }
  return r
})
const passa = (i: Item) => filtro.value === 'tudo'
  || (filtro.value === 'conta' ? i.tipo === 'conta' || i.tipo === 'outro' : i.tipo === filtro.value)

/*
 * BUSCA (24/12/2026, dono: "pesquisar o nome da pessoa e já aparecer tudo dela"): pelo nome, nº da
 * conta ou pulseira. Achou a pessoa → aparece TUDO das contas dela no período (pedidos, recebidos,
 * abertura, devolução), com um resumo em cima.
 */
const busca = ref('')
const semAcento = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const todosOsItens = computed(() => dias.value.flatMap((d) => d.itens))
/** os nº de conta de quem bate com a busca (null = sem busca) */
const contasAchadas = computed<Set<number> | null>(() => {
  const q = semAcento(busca.value.trim())
  if (!q) return null
  const num = q.replace(/\D/g, '')
  const achou = new Set<number>()
  for (const i of todosOsItens.value) {
    if (i.conta == null) continue
    if (semAcento(i.cliente ?? '').includes(q) || (num && (String(i.conta) === num || (num.length >= 4 && (i.detalhe ?? '').includes(num))))) achou.add(i.conta)
  }
  return achou
})
const daBusca = (i: Item) => !contasAchadas.value || (i.conta != null && contasAchadas.value.has(i.conta))
/** o resumo de quem foi achado: nome, contas, quanto pediu e quanto pagou no período */
const resumoDaBusca = computed(() => {
  const c = contasAchadas.value
  if (!c || !c.size) return null
  const deles = todosOsItens.value.filter((i) => i.conta != null && c.has(i.conta))
  const nomes = [...new Set(deles.map((i) => i.cliente).filter(Boolean))] as string[]
  const pedidos = deles.filter((i) => i.tipo === 'pedido' && !i.riscado)
  const pagos = deles.filter((i) => i.tipo === 'pagamento' && !i.riscado)
  return {
    nomes: nomes.slice(0, 3).join(', ') + (nomes.length > 3 ? '…' : ''),
    contas: [...c].sort((a, b) => a - b).map((n) => `nº ${n}`).join(', '),
    pedidos: pedidos.length,
    pedidosCents: pedidos.reduce((s, i) => s + (i.valorCents ?? 0), 0),
    pagoCents: pagos.reduce((s, i) => s + (i.valorCents ?? 0), 0),
  }
})
/** a lista separada por dia (o mais novo primeiro), só com o que passa no filtro e na busca */
const grupos = computed(() => dias.value
  .map((d) => ({ dia: d.dia, itens: d.itens.filter((i) => passa(i) && daBusca(i)) }))
  .filter((g) => g.itens.length))
const FILTROS = [{ id: 'tudo', nome: 'Tudo' }, { id: 'pedido', nome: 'Pedidos' }, { id: 'pagamento', nome: 'Recebidos' }, { id: 'conta', nome: 'Contas' }] as const

function nomeDoDia(d: string) {
  const [a, m, dd] = d.split('-').map(Number)
  const data = new Date(a!, m! - 1, dd)
  const curta = data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
  if (d === hoje) return `Hoje · ${curta}`
  if (d === diasAtras(1)) return `Ontem · ${curta}`
  return data.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: '2-digit' })
}
const hora = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit' })
const dataCurta = (d: string) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit' })

/* ---------- o desenho de cada linha ---------- */
type Tipo = 'pedido' | 'pagamento' | 'abrir' | 'fechar' | 'devolver' | 'cancelar' | 'pulseira' | 'limite' | 'outro'
function tipoDe(i: Item): Tipo {
  if (i.tipo === 'pedido') return 'pedido'
  if (i.tipo === 'pagamento') return 'pagamento'
  if (i.tipo === 'conta') return 'abrir'
  const a = i.acao ?? ''
  const t = i.titulo
  if (a === 'fechar' || t === 'Conta fechada') return 'fechar'
  if (a === 'devolver' || t === 'Devolução') return 'devolver'
  if (['desfazer_pedido', 'cancelar_item', 'anular_pagamento', 'nao_paga'].includes(a) || /desfeito|cancelado|anulado/i.test(t)) return 'cancelar'
  if (a.includes('pulseira') || /pulseira/i.test(t)) return 'pulseira'
  if (a === 'limite' || /limite/i.test(t)) return 'limite'
  return 'outro'
}
const COR: Record<Tipo, string> = {
  pedido: 'bg-acao-claro text-acao', pagamento: 'bg-ok-claro text-ok', abrir: 'bg-acao-claro text-acao',
  fechar: 'bg-ok-claro text-ok', devolver: 'bg-ink-100 text-ink-800', cancelar: 'bg-ink-100 text-erro',
  pulseira: 'bg-ink-100 text-ink-800', limite: 'bg-ink-100 text-ink-800', outro: 'bg-ink-100 text-ink-700',
}
const ICONE: Record<Tipo, string> = {
  pedido: 'M4 6h16M4 12h16M4 18h10',
  pagamento: 'M3 7h18v10H3zM12 12a2 2 0 100-.01',
  abrir: 'M12 5v14M5 12h14',
  fechar: 'M5 12l5 5L20 7',
  devolver: 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3',
  cancelar: 'M18 6L6 18M6 6l12 12',
  pulseira: 'M8.5 8.5a5 5 0 010 7M12 6a8.5 8.5 0 010 12M15.5 3.5a12 12 0 010 17',
  limite: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  outro: 'M12 8v4l3 2M12 3a9 9 0 100 18 9 9 0 000-18z',
}
function titulo(i: Item) {
  return i.tipo === 'pedido' ? 'Pedido' : i.titulo
}
/** quem: o cliente e a conta, numa linha só */
function quem(i: Item) {
  if (i.cliente && i.conta) return `nº ${i.conta} · ${i.cliente}`
  if (i.conta) return `Conta nº ${i.conta}`
  return i.cliente ?? ''
}
const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** a linha cinza: os itens do pedido, ou o texto do registro sem repetir o título */
function detalhe(i: Item) {
  if (i.tipo === 'pedido') {
    const itens = i.linhas?.length ? i.linhas.map((l) => `${l.qtd}× ${l.nome}`).join(', ') : i.detalhe
    return i.ponto ? `${i.ponto} · ${itens}` : itens
  }
  if (i.tipo === 'pagamento') return i.riscado ? 'Pagamento anulado' : ''
  let t = (i.detalhe ?? '').trim()
  if (i.tipo === 'conta') {
    // "Conta 18 aberta para Maria com a pulseira 123" → "Pulseira 123"
    const uid = t.match(/pulseira\s+(\S+)/i)?.[1]
    const sozinha = /primeiro pedido/i.test(t)
    return [sozinha ? 'Aberta no 1º pedido' : '', uid ? `Pulseira ${uid}` : ''].filter(Boolean).join(' · ')
  }
  // "Devolução: 1× COPO…" → "1× COPO…"; "Conta 18: …" → "…"
  t = t.replace(new RegExp(`^${escapar(i.titulo)}\\s*[:·—-]\\s*`, 'i'), '')
  t = t.replace(/^Conta\s+(nº\s*)?\d+\s*[:·—-]\s*/i, '')
  return t === i.titulo ? '' : t
}
</script>

<template>
  <section class="space-y-3" data-tela="historico">
    <!-- o período, numa fileira só (cabe nos 360 px). Tocar no que já está escolhido atualiza;
         em "Hoje" a lista também se atualiza sozinha a cada 30 s -->
    <div class="grid grid-cols-5 gap-1.5" data-parte="periodo">
      <button v-for="p in PERIODOS" :key="p.id" type="button" class="min-h-[40px] rounded-full border px-1 text-[13px] font-semibold transition"
              :class="periodo === p.id ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800'" @click="escolherPeriodo(p.id)">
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

    <p v-if="erro && !aberto" class="faixa-erro" role="alert">{{ erro }}</p>
    <p v-else-if="carregando && !dias.length" class="card p-6 text-center text-ink-600">Carregando…</p>
    <div v-else-if="!dias.length" class="card p-8 text-center">
      <p class="font-semibold text-ink-800">Nada por aqui</p>
      <p class="mt-1 text-sm text-ink-600">Esta maquininha não fez nada {{ textoDoPeriodo }}.</p>
    </div>

    <template v-if="dias.length">
      <!-- o resumo: três números num cartão só -->
      <div class="card grid grid-cols-3 divide-x divide-linha px-0 py-3 text-center" data-parte="resumo">
        <div class="px-2">
          <p class="text-xs text-ink-600">Vendido</p>
          <p class="titulo mt-0.5 text-[17px] font-bold tabular-nums">{{ reais(resumo.pedidosCents) }}</p>
          <p class="text-xs text-ink-500">{{ resumo.pedidos }} {{ resumo.pedidos === 1 ? 'pedido' : 'pedidos' }}</p>
        </div>
        <div class="px-2">
          <p class="text-xs text-ink-600">Recebido</p>
          <p class="titulo mt-0.5 text-[17px] font-bold tabular-nums text-ok">{{ reais(resumo.recebidoCents) }}</p>
        </div>
        <div class="px-2">
          <p class="text-xs text-ink-600">Contas</p>
          <p class="titulo mt-0.5 text-[17px] font-bold tabular-nums">{{ resumo.contas }}</p>
          <p class="text-xs text-ink-500">{{ resumo.contas === 1 ? 'aberta' : 'abertas' }}</p>
        </div>
      </div>

      <!-- busca: nome, nº da conta ou pulseira -->
      <div class="relative" data-parte="busca">
        <svg viewBox="0 0 24 24" class="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-500" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
        <input :value="busca" type="text" inputmode="search" autocomplete="off" @input="busca = ($event.target as HTMLInputElement).value" class="campo min-h-[48px] w-full pl-11 pr-11" placeholder="Buscar nome ou nº da conta" aria-label="Buscar no histórico">
        <button v-if="busca" type="button" class="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-ink-600 active:bg-ink-100" aria-label="Limpar busca" @click="busca = ''">✕</button>
      </div>
      <div v-if="resumoDaBusca" class="card p-4" data-parte="resumo-busca">
        <p class="font-bold text-ink-900">{{ resumoDaBusca.nomes || 'Cliente' }}</p>
        <p class="text-sm text-ink-600">Conta {{ resumoDaBusca.contas }} · {{ textoDoPeriodo }}</p>
        <div class="mt-2 grid grid-cols-2 gap-2 text-center">
          <div class="rounded-card bg-ink-50 py-2"><p class="text-xs text-ink-600">Pediu</p><p class="font-bold tabular-nums">{{ reais(resumoDaBusca.pedidosCents) }}</p><p class="text-xs text-ink-500">{{ resumoDaBusca.pedidos }} {{ resumoDaBusca.pedidos === 1 ? 'pedido' : 'pedidos' }}</p></div>
          <div class="rounded-card bg-ok-claro py-2"><p class="text-xs text-ink-600">Pagou aqui</p><p class="font-bold tabular-nums text-ok">{{ reais(resumoDaBusca.pagoCents) }}</p></div>
        </div>
      </div>

      <!-- filtro -->
      <div class="grid grid-cols-4 rounded-card border border-linha bg-white p-1" data-parte="filtro">
        <button v-for="f in FILTROS" :key="f.id" type="button" class="min-h-[38px] rounded-card text-sm font-semibold transition"
                :class="filtro === f.id ? 'bg-acao text-white' : 'text-ink-700'" @click="filtro = f.id">{{ f.nome }}</button>
      </div>

      <p v-if="!grupos.length" class="card p-6 text-center text-ink-600">
        <template v-if="busca">Ninguém com "{{ busca }}" {{ textoDoPeriodo }}.<template v-if="periodo === 'hoje' || periodo === 'ontem'"> Tente em 7 ou 30 dias.</template></template>
        <template v-else>Nada deste tipo {{ textoDoPeriodo }}.</template>
      </p>

      <!-- a lista, separada por dia -->
      <div v-for="g in grupos" :key="g.dia" data-parte="lista">
        <p class="mb-1.5 mt-1 px-1 text-xs font-bold uppercase tracking-wider text-ink-500">{{ nomeDoDia(g.dia) }}</p>
        <ul class="card divide-y divide-linha overflow-hidden p-0">
          <li v-for="(i, k) in g.itens" :key="k" class="flex items-center gap-3 px-3.5 py-3"
              :class="[i.riscado ? 'opacity-60' : '', i.tipo === 'pedido' ? 'cursor-pointer active:bg-ink-100' : '']"
              @click="i.tipo === 'pedido' ? (aberto = i) : null">
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full" :class="COR[tipoDe(i)]">
              <svg viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE[tipoDe(i)]" /></svg>
            </span>
            <span class="min-w-0 flex-1">
              <span class="flex items-baseline justify-between gap-3">
                <span class="truncate font-semibold text-ink-900" :class="i.riscado ? 'line-through' : ''">{{ titulo(i) }}</span>
                <span v-if="i.valorCents !== null" class="shrink-0 font-bold tabular-nums"
                      :class="[i.riscado ? 'line-through' : '', i.tipo === 'pagamento' && !i.riscado ? 'text-ok' : 'text-ink-900']">
                  {{ i.tipo === 'pagamento' && !i.riscado ? '+ ' : '' }}{{ reais(i.valorCents) }}
                </span>
              </span>
              <span class="mt-0.5 flex items-baseline justify-between gap-3 text-sm text-ink-600">
                <span class="truncate">{{ quem(i) }}</span>
                <span class="shrink-0 tabular-nums">{{ hora(i.quando) }}</span>
              </span>
              <span v-if="detalhe(i) || i.semInternet" class="mt-0.5 line-clamp-2 block text-xs leading-snug text-ink-500">
                {{ detalhe(i) }}<template v-if="i.semInternet">{{ detalhe(i) ? ' · ' : '' }}feito sem internet</template>
              </span>
            </span>
          </li>
        </ul>
      </div>
    </template>

    <!-- detalhe do pedido -->
    <div v-if="aberto" class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3" data-parte="detalhe" @click.self="aberto = null">
      <div class="card w-full max-w-md space-y-3 p-5">
        <div>
          <p class="titulo text-xl font-bold">Pedido · <span class="valor-inteiro">{{ reais(aberto.valorCents ?? 0) }}</span></p>
          <p class="text-sm text-ink-600">{{ dataCurta(aberto.quando) }} · {{ hora(aberto.quando) }}<template v-if="aberto.ponto"> · {{ aberto.ponto }}</template><template v-if="aberto.conta"> · Conta nº {{ aberto.conta }}</template><template v-if="aberto.cliente"> · {{ aberto.cliente }}</template></p>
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
