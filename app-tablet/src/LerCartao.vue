<script setup lang="ts">
/**
 * Ler cartão (pedido do dono, 20/12/2026): só pra ACOMPANHAR. Encosta o cartão e vê quanto já
 * gastou, o limite, quanto ainda pode gastar e o que foi lançado. Não muda nada na conta.
 * Usa `GET /api/comandas/pulseira/<uid>` e `GET /api/comandas/conta/<id>` (já liberados pra maquininha).
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { subirAoMudar } from '~/composables/topo'
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'

interface Item { id: string; nome: string; quantidade: number; subtotalCents: number; cancelado: boolean; feitoEm: string; ponto: string | null }
interface Dados {
  conta: { id: string; numero: number; nome: string; limiteCents: number; totalCents: number; pagoCents: number; faltaCents: number; situacao: string }
  itens: Item[]
}
const tela = ref<'ler' | 'ver'>('ler')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
const dados = ref<Dados | null>(null)
const uid = ref('')
const erro = ref('')
const aviso = ref('')
const lendo = ref(false)

async function aoLer(lido: string) {
  if (lendo.value) return
  erro.value = ''
  aviso.value = ''
  lendo.value = true
  try {
    const r = await chamar<any>(`/api/comandas/pulseira/${encodeURIComponent(lido)}`)
    if (r.tipo !== 'em_uso' || !r.conta?.id) {
      bip('erro')
      dados.value = null
      tela.value = 'ler'
      aviso.value = r.tipo === 'bloqueada' ? `O cartão ${lido} está bloqueado.` : `O cartão ${lido} não tem conta aberta.`
      return
    }
    dados.value = await chamar<Dados>(`/api/comandas/conta/${r.conta.id}`)
    uid.value = lido
    bip('ok')
    tela.value = 'ver'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e, 'Não consegui ler a conta. Tente de novo.')
  } finally {
    lendo.value = false
  }
}
// já pode encostar outro cartão com a conta aberta na tela
useLeitorDePulseira(aoLer, computed(() => !lendo.value))

const conta = computed(() => dados.value?.conta ?? null)
const itens = computed(() => (dados.value?.itens ?? []).filter((i) => !i.cancelado).slice().reverse())
const gasto = computed(() => conta.value?.totalCents ?? 0)
const limite = computed(() => conta.value?.limiteCents ?? 0)
const podeGastar = computed(() => Math.max(limite.value - gasto.value, 0))
const usado = computed(() => limite.value ? Math.min(100, Math.round((gasto.value / limite.value) * 100)) : 0)
const corDaBarra = computed(() => usado.value >= 90 ? 'bg-erro' : usado.value >= 70 ? 'bg-alerta' : 'bg-acao')
const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bahia' })

function outroCartao() { tela.value = 'ler'; dados.value = null; uid.value = ''; erro.value = ''; aviso.value = '' }
function voltar(e: Event) { if (tela.value !== 'ler') { e.preventDefault(); outroCartao() } }
onMounted(() => window.addEventListener('comanda:voltar', voltar))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltar))
</script>

<template>
  <div class="mx-auto max-w-xl space-y-4" data-tela="ler-cartao">
    <div>
      <h1 class="titulo text-2xl font-bold">Ler cartão</h1>
      <p class="text-sm text-ink-600">Veja quanto o cliente já gastou. Só consulta, não muda nada.</p>
    </div>
    <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>

    <!-- LER -->
    <section v-if="tela === 'ler'" class="space-y-3">
      <div class="card flex flex-col items-center gap-3 p-12 text-center">
        <div class="flex h-24 w-24 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-12 w-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-2xl font-bold">{{ lendo ? 'Lendo…' : 'Encoste o cartão' }}</p>
      </div>
      <p v-if="aviso" class="faixa-aviso text-center text-base">{{ aviso }}</p>
    </section>

    <!-- VER -->
    <section v-else-if="conta" class="space-y-3">
      <div class="card p-5">
        <p class="text-sm font-semibold text-ink-600">Conta nº {{ conta.numero }} · cartão {{ uid }}</p>
        <p class="titulo line-clamp-2 text-2xl font-bold">{{ conta.nome }}</p>

        <p class="mt-3 text-xs font-semibold uppercase tracking-wider text-ink-600">Já gastou</p>
        <p class="titulo text-4xl font-bold tabular-nums text-acao" data-parte="gastou">{{ reais(gasto) }}</p>

        <template v-if="limite">
          <div class="mt-3 h-3 overflow-hidden rounded-full bg-ink-100">
            <div class="h-full rounded-full transition-all" :class="corDaBarra" :style="{ width: `${usado}%` }" />
          </div>
          <div class="mt-3 grid grid-cols-2 gap-2">
            <div class="rounded-card bg-fundo-cinza p-2.5">
              <p class="text-xs font-semibold uppercase tracking-wider text-ink-600">Limite</p>
              <p class="titulo whitespace-nowrap text-lg font-bold tabular-nums">{{ reais(limite) }}</p>
            </div>
            <div class="rounded-card bg-fundo-cinza p-2.5">
              <p class="text-xs font-semibold uppercase tracking-wider text-ink-600">Pode gastar</p>
              <p class="titulo whitespace-nowrap text-lg font-bold tabular-nums" data-parte="pode-gastar">{{ reais(podeGastar) }}</p>
            </div>
          </div>
        </template>
        <p v-else class="mt-2 text-sm text-ink-600">Cartão sem limite.</p>

        <p v-if="conta.pagoCents" class="mt-3 text-sm text-ink-700">Já pagou {{ reais(conta.pagoCents) }} · falta <b>{{ reais(conta.faltaCents) }}</b></p>
      </div>

      <div class="card overflow-hidden">
        <p class="border-b border-linha px-4 py-2.5 text-sm font-bold text-ink-700">O que foi lançado ({{ itens.length }})</p>
        <ul v-if="itens.length" class="divide-y divide-linha">
          <li v-for="i in itens" :key="i.id" class="flex items-center gap-3 px-4 py-2.5">
            <span class="w-11 shrink-0 text-xs tabular-nums text-ink-500">{{ hora(i.feitoEm) }}</span>
            <span class="min-w-0 flex-1">
              <span class="block break-words font-semibold leading-tight">{{ i.quantidade > 1 ? `${i.quantidade}× ` : '' }}{{ i.nome }}</span>
              <span v-if="i.ponto" class="block text-xs text-ink-500">{{ i.ponto }}</span>
            </span>
            <span class="shrink-0 font-bold tabular-nums">{{ reais(i.subtotalCents) }}</span>
          </li>
        </ul>
        <p v-else class="px-4 py-6 text-center text-ink-600">Nada lançado ainda.</p>
      </div>

      <button type="button" class="btn-primario min-h-[56px] w-full text-lg" data-acao="outro-cartao" @click="outroCartao">Ler outro cartão</button>
    </section>
  </div>
</template>
