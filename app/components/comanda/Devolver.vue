<script setup lang="ts">
/**
 * Devolver (19/12/2026, pedido do dono) — o cliente devolve o que sobrou fechado antes de pagar
 * (comprou 10 cervejas, sobrou 1). Encosta a pulseira → aparece o que foi lançado, somado por
 * produto → toca no item, escolhe quantas voltam → confirma → o valor sai da conta.
 * Só caixa e gerente (o servidor confere). Cortesia não aparece. Produto a quilo (25/12/2026, dono):
 * cada porção pesada é uma linha e volta inteira.
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { subirAoMudar } from '~/composables/topo'
import { chamar, mensagemDoErro, noAppDoTablet, novoIdLocal } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'

type Linha = { chave: string; produtoId: string | null; nome: string; precoCents: number; quantidade: number; totalCents: number
  /** só no produto a quilo: qual porção, e a que horas foi pesada */
  itemId?: string; pesadoEm?: string }
type Tela = 'ler' | 'lista' | 'quantos' | 'tudo' | 'feito'
const tela = ref<Tela>('ler')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
const erro = ref('')
const aviso = ref('')
const uid = ref('')
const dados = ref<any>(null)
const escolhido = ref<Linha | null>(null)
const quantos = ref(1)
const enviando = ref(false)
const ultima = ref<{ nome: string; quantidade: number; valorCents: number } | null>(null)

const hora = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit' })
const conta = computed(() => dados.value?.conta)
const linhas = computed<Linha[]>(() => {
  const m = new Map<string, Linha>()
  for (const i of dados.value?.itens ?? []) {
    if (i.cancelado || !(i.precoCents > 0)) continue
    if (i.pesoGramas != null) {
      m.set(i.id, { chave: i.id, produtoId: i.produtoId ?? null, nome: i.nome, precoCents: i.precoCents, quantidade: i.quantidade, totalCents: i.subtotalCents, itemId: i.id, pesadoEm: i.feitoEm })
      continue
    }
    const chave = `${i.produtoId ?? i.nome}|${i.precoCents}`
    const l = m.get(chave) ?? { chave, produtoId: i.produtoId ?? null, nome: i.nome, precoCents: i.precoCents, quantidade: 0, totalCents: 0 }
    l.quantidade += i.quantidade
    l.totalCents += i.subtotalCents
    m.set(chave, l)
  }
  return [...m.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
})

async function carregar(contaId: string) {
  dados.value = await chamar<any>(`/api/comandas/conta/${contaId}`)
}

async function aoLer(lido: string) {
  if (tela.value === 'quantos' || enviando.value) return
  erro.value = ''
  aviso.value = ''
  try {
    const r = await chamar<any>(`/api/comandas/pulseira/${encodeURIComponent(lido)}`)
    if (r.tipo !== 'em_uso') {
      bip('erro')
      dados.value = null
      tela.value = 'ler'
      aviso.value = r.tipo === 'bloqueada' ? `Pulseira ${lido} está bloqueada.` : `O cartão ${lido} não está registrado em nenhuma pessoa (ou a conta já foi paga). Nada para devolver.`
      return
    }
    uid.value = lido
    await carregar(r.conta.id)
    bip('ok')
    if (conta.value?.situacao !== 'aberta') {
      aviso.value = 'Esta conta já foi fechada. Devolução depois de pago é acertada no caixa, por fora.'
    }
    tela.value = 'lista'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  }
}
useLeitorDePulseira(aoLer, computed(() => tela.value !== 'quantos' && tela.value !== 'tudo' && !enviando.value))

function escolher(l: Linha) {
  if (conta.value?.situacao !== 'aberta') return
  escolhido.value = l
  quantos.value = l.itemId ? l.quantidade : 1
  erro.value = ''
  tela.value = 'quantos'
}
function mudar(d: number) {
  const max = escolhido.value?.quantidade ?? 1
  quantos.value = Math.min(max, Math.max(1, quantos.value + d))
}
const valorDaDevolucao = computed(() => escolhido.value?.itemId ? escolhido.value.totalCents : (escolhido.value?.precoCents ?? 0) * quantos.value)

/*
 * CHAVE DE REPETIÇÃO (24/12/2026, auditoria "nada duplicado"): a internet cai, a resposta se
 * perde, o atendente toca de novo — sem chave saíam 2 cervejas em vez de 1. A mesma devolução
 * (conta + produto + preço + quantidade) leva a MESMA chave até dar certo; o servidor reconhece
 * e não devolve de novo. Depois que deu certo, a chave sai: uma devolução nova ganha outra.
 */
const chaves = new Map<string, string>()
function chaveDe(l: { produtoId?: string | null; nome: string; precoCents: number; itemId?: string }, qtd: number) {
  const a = `${conta.value?.id}|${l.produtoId ?? ''}|${l.nome}|${l.precoCents}|${qtd}|${l.itemId ?? ''}`
  if (!chaves.has(a)) chaves.set(a, 'dev:' + novoIdLocal())
  return { a, chave: chaves.get(a)! }
}

async function confirmar() {
  const l = escolhido.value
  if (!l || enviando.value) return
  enviando.value = true
  erro.value = ''
  try {
    const k = chaveDe(l, quantos.value)
    const r = await chamar<any>(`/api/comandas/conta/${conta.value.id}/corrigir`, {
      method: 'POST',
      body: { acao: 'devolver', produtoId: l.produtoId, nome: l.nome, precoCents: l.precoCents, quantidade: quantos.value, chave: k.chave, itemId: l.itemId },
    })
    chaves.delete(k.a)
    ultima.value = { nome: l.nome, quantidade: quantos.value, valorCents: valorDaDevolucao.value }
    await carregar(r.conta?.id ?? conta.value.id)
    bip('ok')
    tela.value = 'feito'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally {
    enviando.value = false
  }
}
/*
 * Devolver TUDO de uma vez (20/12/2026, dono: "remover todos os itens de vez e salvar").
 * Manda um "devolver" por produto, na ordem; se um falhar, para e mostra o que já saiu.
 */
const totalDeTudo = computed(() => linhas.value.reduce((s, l) => s + l.totalCents, 0))
const qtdDeTudo = computed(() => linhas.value.reduce((s, l) => s + l.quantidade, 0))
function pedirTudo() {
  if (conta.value?.situacao !== 'aberta' || !linhas.value.length) return
  erro.value = ''
  tela.value = 'tudo'
}
async function devolverTudo() {
  if (enviando.value) return
  enviando.value = true
  erro.value = ''
  const lista = [...linhas.value]
  let feitos = 0
  let valor = 0
  try {
    for (const l of lista) {
      const k = chaveDe(l, l.quantidade)
      await chamar<any>(`/api/comandas/conta/${conta.value.id}/corrigir`, {
        method: 'POST',
        body: { acao: 'devolver', produtoId: l.produtoId, nome: l.nome, precoCents: l.precoCents, quantidade: l.quantidade, chave: k.chave, itemId: l.itemId },
      })
      chaves.delete(k.a)
      feitos += l.quantidade
      valor += l.itemId ? l.totalCents : l.precoCents * l.quantidade
    }
    ultima.value = { nome: 'itens', quantidade: feitos, valorCents: valor }
    await carregar(conta.value.id)
    bip('ok')
    tela.value = 'feito'
  } catch (e) {
    bip('erro')
    erro.value = feitos
      ? `Devolvi ${feitos} item(ns) (${reais(valor)}), mas parou: ${mensagemDoErro(e)}`
      : mensagemDoErro(e)
    try { await carregar(conta.value.id) } catch { /* fica a lista de antes */ }
    tela.value = 'lista'
  } finally {
    enviando.value = false
  }
}
function proximo() {
  chaves.clear() // cliente novo: nenhuma devolução repetida a reconhecer
  dados.value = null
  escolhido.value = null
  ultima.value = null
  aviso.value = ''
  erro.value = ''
  tela.value = 'ler'
}
/* "Voltar" do topo e do Android (21/12/2026, dono): um passo por vez; da leitura vai ao Menu */
function voltarUmPasso(e: Event) {
  if (tela.value === 'ler') return
  e.preventDefault()
  if (enviando.value) return
  if (tela.value === 'quantos' || tela.value === 'tudo') { erro.value = ''; tela.value = 'lista' }
  else proximo()
}
onMounted(() => window.addEventListener('comanda:voltar', voltarUmPasso))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltarUmPasso))
</script>

<template>
  <div class="mx-auto max-w-4xl space-y-4" data-tela="devolver">
    <div>
      <h1 class="titulo text-2xl font-bold">Devolver item</h1>
      <p class="text-sm text-ink-600">O cliente devolve o que sobrou fechado e o valor sai da conta dele.</p>
    </div>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>

    <!-- LER -->
    <section v-if="tela === 'ler'" class="space-y-3">
      <div class="card flex flex-col items-center gap-3 p-12 text-center">
        <div class="flex h-24 w-24 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-12 w-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-2xl font-bold">Encoste a pulseira do cliente</p>
      </div>
      <p v-if="aviso" class="faixa-aviso text-center text-base">{{ aviso }}</p>
    </section>

    <!-- LISTA -->
    <section v-else-if="tela === 'lista' && conta" class="space-y-4">
      <div class="card p-5">
        <p class="text-sm font-semibold text-ink-600">Conta nº {{ conta.numero }} · pulseira {{ uid }}</p>
        <p class="titulo line-clamp-2 text-2xl font-bold">{{ conta.nome }}</p>
        <p class="mt-1 flex flex-wrap items-baseline justify-between gap-x-3"><span class="font-semibold">Total da conta</span><span class="titulo ml-auto text-2xl font-bold text-acao tabular-nums">{{ reais(conta.faltaCents) }}</span></p>
      </div>
      <p v-if="aviso" class="faixa-aviso text-base">{{ aviso }}</p>
      <template v-else>
        <button v-if="linhas.length" type="button" class="btn-secundario flex min-h-[60px] w-full items-center justify-center gap-2 border-erro text-lg font-bold text-erro"
                data-acao="devolver-tudo" @click="pedirTudo">
          <svg viewBox="0 0 24 24" class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3" /></svg>
          Devolver tudo ({{ qtdDeTudo }} itens · {{ reais(totalDeTudo) }})
        </button>
        <p class="titulo-bloco">Ou toque no item que o cliente está devolvendo</p>
        <ul class="space-y-2">
          <li v-for="l in linhas" :key="l.chave">
            <button type="button" class="card block min-h-[64px] w-full px-4 py-3 text-left transition active:scale-[0.99] active:bg-acao-claro"
                    data-acao="escolher-item" @click="escolher(l)">
              <span class="block text-lg font-semibold leading-tight text-ink-900"><template v-if="!l.itemId">{{ l.quantidade }}× </template>{{ l.nome }}</span>
              <span class="mt-1 flex items-baseline justify-between gap-3">
                <span v-if="l.itemId" class="min-w-0 text-sm text-ink-600">pesado às {{ hora(l.pesadoEm!) }}</span>
                <span v-else class="min-w-0 text-sm text-ink-600"><span class="tabular-nums">{{ reais(l.precoCents) }}</span> cada</span>
                <span class="titulo font-semibold tabular-nums">{{ reais(l.totalCents) }}</span>
              </span>
            </button>
          </li>
        </ul>
        <p v-if="!linhas.length" class="card p-5 text-center text-ink-600">Nada nesta conta pode ser devolvido. Cortesia não entra.</p>
      </template>
      <button type="button" class="btn-secundario min-h-[56px] w-full" @click="proximo">Outra pulseira</button>
    </section>

    <!-- QUANTOS -->
    <section v-else-if="tela === 'quantos' && escolhido" class="space-y-4">
      <div class="card p-5 text-center">
        <p class="truncate text-sm font-semibold text-ink-600">{{ conta?.nome }}<template v-if="!escolhido.itemId"> · lançou {{ escolhido.quantidade }}</template></p>
        <p class="titulo mt-1 text-2xl font-bold">{{ escolhido.nome }}</p>
        <p v-if="escolhido.itemId" class="mt-3 text-ink-700">Pesado às {{ hora(escolhido.pesadoEm!) }}. Volta a porção inteira.</p>
        <p v-if="!escolhido.itemId" class="mt-4 text-ink-700">Quantos voltam?</p>
        <div v-if="!escolhido.itemId" class="mt-2 flex items-center justify-center gap-5">
          <button type="button" class="btn-secundario h-16 w-16 text-3xl font-bold" :disabled="quantos <= 1" aria-label="Menos um" @click="mudar(-1)">−</button>
          <span class="titulo w-20 text-center text-5xl font-bold tabular-nums" data-parte="quantidade">{{ quantos }}</span>
          <button type="button" class="btn-secundario h-16 w-16 text-3xl font-bold" :disabled="quantos >= escolhido.quantidade" aria-label="Mais um" @click="mudar(1)">+</button>
        </div>
        <button v-if="!escolhido.itemId && escolhido.quantidade > 1" type="button" class="btn-secundario mt-3 min-h-[48px] px-5 font-bold" data-acao="quantos-todos"
                :disabled="quantos === escolhido.quantidade" @click="quantos = escolhido.quantidade">Todos ({{ escolhido.quantidade }})</button>
        <p class="mt-4 text-lg">Sai da conta:</p>
        <p class="titulo text-2xl font-bold text-acao tabular-nums">− {{ reais(valorDaDevolucao) }}</p>
      </div>
      <div class="grid gap-3" :class="noAppDoTablet ? '' : 'grid-cols-2'">
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[64px] text-lg" :disabled="enviando" @click="tela = 'lista'">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] whitespace-normal px-3 text-center text-lg leading-tight" :disabled="enviando" data-acao="confirmar-devolucao" @click="confirmar">
          {{ enviando ? 'Devolvendo…' : 'Confirmar devolução' }}
        </button>
      </div>
    </section>

    <!-- TUDO: confirma antes de tirar tudo da conta -->
    <section v-else-if="tela === 'tudo' && conta" class="space-y-4" data-parte="devolver-tudo">
      <div class="card p-5">
        <p class="truncate text-sm font-semibold text-ink-600">{{ conta.nome }} · conta nº {{ conta.numero }}</p>
        <p class="titulo mt-1 text-2xl font-bold">Devolver tudo?</p>
        <ul class="mt-3 divide-y divide-linha">
          <li v-for="l in linhas" :key="l.chave" class="flex items-baseline justify-between gap-3 py-2">
            <span class="min-w-0 font-semibold"><template v-if="!l.itemId">{{ l.quantidade }}× </template>{{ l.nome }}</span>
            <span class="shrink-0 tabular-nums">{{ reais(l.totalCents) }}</span>
          </li>
        </ul>
        <p class="mt-3 flex items-baseline justify-between border-t border-linha pt-3 text-lg">
          <span>Sai da conta</span><b class="titulo text-2xl text-acao tabular-nums">− {{ reais(totalDeTudo) }}</b>
        </p>
        <p class="mt-1 text-xs text-ink-600">Confira: a comida a quilo entra também. Cortesia não entra.</p>
      </div>
      <div class="grid gap-3" :class="noAppDoTablet ? '' : 'grid-cols-2'">
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[64px] text-lg" :disabled="enviando" @click="tela = 'lista'">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] whitespace-normal px-3 text-center text-lg leading-tight" :disabled="enviando" data-acao="confirmar-tudo" @click="devolverTudo">
          {{ enviando ? 'Devolvendo…' : 'Devolver tudo e salvar' }}
        </button>
      </div>
    </section>

    <!-- FEITO -->
    <section v-else-if="tela === 'feito' && ultima" class="space-y-4">
      <div class="card p-8 text-center">
        <div class="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
          <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
        </div>
        <p class="titulo mt-3 text-2xl font-bold">{{ ultima.nome === 'itens' ? `Tudo devolvido (${ultima.quantidade} itens)` : `${/kg\)$/.test(ultima.nome) ? '' : `${ultima.quantidade}× `}${ultima.nome} devolvido` }}</p>
        <p class="mt-1 text-lg tabular-nums">− {{ reais(ultima.valorCents) }}</p>
        <p class="mt-3 text-ink-700">Novo total da conta</p>
        <p class="titulo font-bold text-acao tabular-nums" :class="reais(conta?.faltaCents ?? 0).length > 13 ? 'text-2xl' : 'text-4xl'">{{ reais(conta?.faltaCents ?? 0) }}</p>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <button type="button" class="btn-secundario min-h-[64px] text-lg" @click="tela = 'lista'">Devolver outro item</button>
        <RouterLink :to="{ query: { aba: 'pagar' } }" class="btn-primario flex min-h-[64px] items-center justify-center text-lg">Ir para Receber</RouterLink>
      </div>
      <button type="button" class="btn-secundario min-h-[56px] w-full" @click="proximo">Próximo cliente</button>
    </section>
  </div>
</template>
