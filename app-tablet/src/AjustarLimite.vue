<script setup lang="ts">
/**
 * Ajustar limite (pedido do dono, 20/12/2026): no menu de toda maquininha. Encosta o cartão,
 * vê o limite e o quanto já gastou, digita o novo valor (máscara de R$) e salva.
 * Atalhos de +R$ 100 / +R$ 500 / −R$ 100 pra não precisar digitar. "Sem limite" = R$ 0,00.
 * Servidor: `POST /api/comandas/limite` (não deixa ficar abaixo do que já foi gasto).
 */
import CampoMoeda from '~/components/CampoMoeda.vue'
import { subirAoMudar } from '~/composables/topo'
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'

interface Conta { id: string; numero: number; nome: string; limiteCents: number; totalCents: number; faltaCents: number; situacao: string }
const tela = ref<'ler' | 'ajustar' | 'feito'>('ler')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
const conta = ref<Conta | null>(null)
const uid = ref('')
const novo = ref(0)
const erro = ref('')
const aviso = ref('')
const salvando = ref(false)

async function aoLer(lido: string) {
  if (salvando.value) return
  erro.value = ''
  aviso.value = ''
  try {
    const r = await chamar<any>(`/api/comandas/pulseira/${encodeURIComponent(lido)}`)
    if (r.tipo !== 'em_uso' || r.conta?.situacao !== 'aberta') {
      bip('erro')
      conta.value = null
      tela.value = 'ler'
      aviso.value = r.tipo === 'bloqueada' ? `O cartão ${lido} está bloqueado.` : `O cartão ${lido} não tem conta aberta. Abra a conta primeiro em "Abrir conta".`
      return
    }
    uid.value = lido
    conta.value = r.conta
    novo.value = r.conta.limiteCents
    bip('ok')
    tela.value = 'ajustar'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  }
}
useLeitorDePulseira(aoLer, computed(() => !salvando.value))

const gasto = computed(() => conta.value?.totalCents ?? 0)
const abaixoDoGasto = computed(() => novo.value > 0 && novo.value < gasto.value)
function somar(cents: number) { novo.value = Math.max(0, novo.value + cents) }

async function salvar() {
  if (!conta.value || salvando.value || abaixoDoGasto.value) return
  erro.value = ''
  salvando.value = true
  try {
    const r = await chamar<{ conta: Conta }>('/api/comandas/limite', { method: 'POST', body: { comandaId: conta.value.id, limiteCents: novo.value } })
    conta.value = r.conta ?? { ...conta.value, limiteCents: novo.value }
    bip('ok')
    tela.value = 'feito'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e, 'Não consegui salvar o limite. Tente de novo.')
  } finally {
    salvando.value = false
  }
}
function outroCartao() { tela.value = 'ler'; conta.value = null; uid.value = ''; erro.value = ''; aviso.value = '' }

// botão de voltar do Android: volta pro passo de ler, antes de sair pro menu
function voltar(e: Event) { if (tela.value !== 'ler') { e.preventDefault(); outroCartao() } }
onMounted(() => window.addEventListener('comanda:voltar', voltar))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltar))
</script>

<template>
  <div class="mx-auto max-w-xl space-y-4" data-tela="ajustar-limite">
    <div>
      <h1 class="titulo text-2xl font-bold">Ajustar limite</h1>
      <p class="text-sm text-ink-600">Aumente ou diminua quanto o cliente pode gastar no cartão.</p>
    </div>
    <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>

    <!-- LER -->
    <section v-if="tela === 'ler'" class="space-y-3">
      <div class="card flex flex-col items-center gap-3 p-12 text-center">
        <div class="flex h-24 w-24 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-12 w-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-2xl font-bold">Encoste o cartão do cliente</p>
      </div>
      <p v-if="aviso" class="faixa-aviso text-center text-base">{{ aviso }}</p>
    </section>

    <!-- AJUSTAR -->
    <section v-else-if="tela === 'ajustar' && conta" class="space-y-4">
      <div class="card p-5">
        <p class="text-sm font-semibold text-ink-600">Conta nº {{ conta.numero }} · cartão {{ uid }}</p>
        <p class="titulo line-clamp-2 text-2xl font-bold">{{ conta.nome }}</p>
        <div class="mt-3 grid grid-cols-2 gap-2">
          <div class="rounded-card bg-fundo-cinza p-2.5">
            <p class="text-xs font-semibold uppercase tracking-wider text-ink-600">Limite</p>
            <p class="titulo whitespace-nowrap text-lg font-bold tabular-nums" data-parte="limite-atual">{{ conta.limiteCents ? reais(conta.limiteCents) : 'Sem limite' }}</p>
          </div>
          <div class="rounded-card bg-fundo-cinza p-2.5">
            <p class="text-xs font-semibold uppercase tracking-wider text-ink-600">Gastou</p>
            <p class="titulo whitespace-nowrap text-lg font-bold tabular-nums">{{ reais(gasto) }}</p>
          </div>
        </div>
      </div>

      <div class="card space-y-3 p-5">
        <label class="block">
          <span class="rotulo">Novo limite</span>
          <CampoMoeda v-model="novo" :maximo="10_000_000" class="text-xl" />
        </label>
        <div class="grid grid-cols-3 gap-2">
          <button type="button" class="btn-secundario min-h-[52px] whitespace-nowrap px-1 text-sm font-bold" data-acao="menos-100" @click="somar(-10000)">− R$ 100</button>
          <button type="button" class="btn-secundario min-h-[52px] whitespace-nowrap px-1 text-sm font-bold" data-acao="mais-100" @click="somar(10000)">+ R$ 100</button>
          <button type="button" class="btn-secundario min-h-[52px] whitespace-nowrap px-1 text-sm font-bold" data-acao="mais-500" @click="somar(50000)">+ R$ 500</button>
        </div>
        <p v-if="abaixoDoGasto" class="faixa-aviso text-sm">O limite não pode ficar abaixo do que já foi gasto ({{ reais(gasto) }}).</p>
        <p v-else-if="novo === 0" class="text-sm text-ink-600">R$ 0,00 = sem limite.</p>
        <p v-else class="text-sm text-ink-600">Ainda pode gastar {{ reais(Math.max(novo - gasto, 0)) }}.</p>
        <button type="button" class="btn-primario min-h-[56px] w-full text-lg" data-acao="salvar-limite"
                :disabled="salvando || abaixoDoGasto || novo === conta.limiteCents" @click="salvar">
          {{ salvando ? 'Salvando…' : 'Salvar limite' }}
        </button>
        <button type="button" class="btn-secundario min-h-[48px] w-full" @click="outroCartao">Outro cartão</button>
      </div>
    </section>

    <!-- FEITO -->
    <section v-else-if="tela === 'feito' && conta" class="card flex flex-col items-center gap-3 p-8 text-center">
      <div class="flex h-20 w-20 items-center justify-center rounded-full bg-acao-claro text-acao">
        <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7" /></svg>
      </div>
      <p class="titulo text-2xl font-bold">Limite salvo</p>
      <p class="text-lg">{{ conta.nome }}: <b class="tabular-nums">{{ conta.limiteCents ? reais(conta.limiteCents) : 'sem limite' }}</b></p>
      <button type="button" class="btn-primario min-h-[56px] w-full text-lg" @click="outroCartao">Ajustar outro cartão</button>
    </section>
  </div>
</template>
