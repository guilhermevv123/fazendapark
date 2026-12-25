<script setup lang="ts">
/**
 * Segunda via do cartão (25/12/2026, dono): a pessoa perdeu o cartão. Digita o CPF, toca na conta
 * dela, encosta o cartão novo e pronto: a conta é a mesma (consumo, limite, histórico), só o cartão
 * muda. O perdido fica bloqueado: se alguém encostar, a maquininha avisa e não vende.
 * Servidor: `POST /api/comandas/segunda-via` (procura) e a correção `trocar_pulseira` (troca).
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { chamar, mensagemDoErro, sincronizar } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'
import { subirAoMudar } from '~/composables/topo'

interface Conta { id: string; numero: number; nome: string; limiteCents: number; totalCents: number; faltaCents: number; pulseira: string | null; abertaEm: string }
const tela = ref<'cpf' | 'escolher' | 'encostar' | 'feito'>('cpf')
subirAoMudar(tela)
const cpf = ref('')
const contas = ref<Conta[]>([])
const conta = ref<Conta | null>(null)
const novoUid = ref('')
const erro = ref('')
const aviso = ref('')
const ocupado = ref(false)

const hora = (d: string) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function digitarCpf(e: Event) {
  const el = e.target as HTMLInputElement
  const d = el.value.replace(/\D/g, '').slice(0, 11)
  cpf.value = d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2')
  if (el.value !== cpf.value) el.value = cpf.value
  erro.value = ''
  aviso.value = ''
  if (d.length === 11) { el.blur(); procurar() } // completou: procura sozinho
}
async function procurar() {
  if (ocupado.value) return
  const digitado = cpf.value
  erro.value = ''
  aviso.value = ''
  ocupado.value = true
  try {
    const r = await chamar<any>('/api/comandas/segunda-via', { method: 'POST', body: { documento: digitado }, timeout: 15_000 })
    if (cpf.value !== digitado || tela.value !== 'cpf') return // mudou enquanto procurava
    if (!r.contas.length) {
      bip('erro')
      aviso.value = r.ultima
        ? `A conta de ${r.ultima.nome} (nº ${r.ultima.numero}) já foi fechada. Para um cartão novo, use "Abrir conta".`
        : 'Nenhuma conta aberta com este CPF. Confira o número, ou procure pelo nome em "Contas de hoje".'
      return
    }
    bip('ok')
    contas.value = r.contas
    tela.value = 'escolher'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e, 'Não consegui procurar. Tente de novo.')
  } finally {
    ocupado.value = false
  }
}
function escolher(c: Conta) { conta.value = c; erro.value = ''; tela.value = 'encostar' }

async function aoLer(uid: string) {
  const c = conta.value
  if (ocupado.value) return
  if (tela.value !== 'encostar' || !c) {
    if (tela.value === 'escolher') { bip('erro'); erro.value = 'Toque primeiro na conta da pessoa. Depois encoste o cartão novo.' }
    return
  }
  erro.value = ''
  if (uid === c.pulseira) { bip('erro'); erro.value = 'Este é o cartão antigo desta conta. Encoste um cartão novo.'; return }
  ocupado.value = true
  try {
    await chamar(`/api/comandas/conta/${c.id}/corrigir`, {
      method: 'POST', timeout: 15_000, body: { acao: 'trocar_pulseira', uid, perdida: true, motivo: 'segunda via do cartão' },
    })
    novoUid.value = uid
    bip('ok')
    tela.value = 'feito'
    sincronizar().catch(() => {}) // a cópia deste aparelho já troca o cartão agora
  } catch (e: any) {
    bip('erro')
    erro.value = e?.data?.data?.codigo === 'em_uso' ? 'Este cartão já está com outra pessoa. Encoste outro cartão.'
      : e?.data?.data?.codigo === 'bloqueada' ? 'Este cartão está bloqueado. Encoste outro cartão.'
        : mensagemDoErro(e, 'Não consegui passar a conta. Encoste o cartão de novo.')
  } finally {
    ocupado.value = false
  }
}
useLeitorDePulseira(aoLer, computed(() => !ocupado.value))

function recomecar() {
  tela.value = 'cpf'; cpf.value = ''; contas.value = []; conta.value = null; novoUid.value = ''; erro.value = ''; aviso.value = ''
}
function voltar(e: Event) {
  if (tela.value === 'cpf') return
  e.preventDefault()
  if (ocupado.value) return // passando a conta: sair agora perdia a resposta
  erro.value = ''
  if (tela.value === 'encostar') tela.value = 'escolher'
  else if (tela.value === 'escolher') tela.value = 'cpf'
  else recomecar()
}
onMounted(() => window.addEventListener('comanda:voltar', voltar))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltar))
</script>

<template>
  <div class="mx-auto max-w-xl space-y-4" data-tela="segunda-via">
    <!-- 1. CPF -->
    <section v-if="tela === 'cpf'" class="space-y-3">
      <div>
        <h1 class="titulo text-2xl font-bold">Perdeu o cartão?</h1>
        <p class="text-sm text-ink-600">Digite o CPF para achar a conta e passar tudo para um cartão novo.</p>
      </div>
      <div class="card space-y-3 p-5">
        <label class="block">
          <span class="rotulo">CPF da pessoa</span>
          <input :value="cpf" class="campo min-h-[56px] text-2xl font-bold tabular-nums" inputmode="numeric" autocomplete="off" placeholder="000.000.000-00"
                 data-campo="cpf" @input="digitarCpf" @keydown.enter="procurar">
        </label>
        <button type="button" class="btn-primario min-h-[56px] w-full text-lg" data-acao="procurar"
                :disabled="ocupado || cpf.length < 14" @click="procurar">{{ ocupado ? 'Procurando…' : 'Procurar' }}</button>
      </div>
      <p v-if="aviso" class="faixa-aviso text-base" data-parte="nao-achou">{{ aviso }}</p>
    </section>

    <!-- 2. A CONTA -->
    <section v-else-if="tela === 'escolher'" class="space-y-3">
      <div>
        <h1 class="titulo text-2xl font-bold">{{ contas.length > 1 ? 'Qual é a conta?' : 'É esta pessoa?' }}</h1>
        <p class="text-sm text-ink-600">Confira o documento e toque na conta.</p>
      </div>
      <button v-for="c in contas" :key="c.id" type="button" data-parte="conta" class="card block w-full p-5 text-left transition active:scale-[0.99] active:bg-acao-claro" @click="escolher(c)">
        <span class="titulo line-clamp-2 text-xl font-bold leading-tight">{{ c.nome }}</span>
        <span class="mt-1 block text-sm text-ink-600">Conta nº {{ c.numero }} · aberta {{ hora(c.abertaEm) }}</span>
        <span class="mt-3 flex items-end justify-between gap-3">
          <span><span class="block text-xs font-semibold uppercase tracking-wider text-ink-600">Gastou</span>
            <span class="titulo whitespace-nowrap text-2xl font-bold tabular-nums">{{ reais(c.totalCents) }}</span></span>
          <span class="shrink-0 rounded-lg bg-acao px-4 py-2.5 text-base font-bold text-white">É esta</span>
        </span>
      </button>
    </section>

    <!-- 3. CARTÃO NOVO -->
    <section v-else-if="tela === 'encostar' && conta" class="space-y-3">
      <div class="card flex flex-col items-center gap-3 px-5 py-8 text-center">
        <div class="flex h-24 w-24 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-12 w-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-2xl font-bold">{{ ocupado ? 'Passando a conta…' : 'Encoste o cartão NOVO' }}</p>
        <p class="text-ink-600">A conta de <b class="text-ink-900">{{ conta.nome }}</b>, com {{ reais(conta.totalCents) }}, passa para ele.</p>
      </div>
      <p class="text-center text-sm text-ink-600">O cartão perdido é bloqueado na hora.</p>
    </section>

    <!-- 4. PRONTO -->
    <section v-else-if="tela === 'feito' && conta" class="card flex flex-col items-center gap-3 p-8 text-center" data-parte="feito">
      <div class="flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
        <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7" /></svg>
      </div>
      <p class="titulo text-2xl font-bold">Cartão novo pronto</p>
      <p class="text-lg"><b>{{ conta.nome }}</b><br>{{ reais(conta.totalCents) }} na conta nº {{ conta.numero }}</p>
      <p class="text-sm text-ink-600">Entregue o cartão {{ novoUid }}. O antigo está bloqueado.</p>
      <button type="button" class="btn-primario min-h-[56px] w-full text-lg" data-acao="outra" @click="recomecar">Outra segunda via</button>
    </section>

    <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>
  </div>
</template>
