<script setup lang="ts">
/**
 * Locais de venda (055): os pontos que vendem no parque (restaurante, bar, sorveteria…).
 *
 * Cada local diz o que vende — o tablet dele só mostra essas categorias do cardápio. Local
 * novo (construíram um quiosque) é um botão: nome, o que vende, salvar. Local não se apaga
 * (tem venda antiga ligada a ele): desativa e some dos tablets.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { dataHora, reais } from '~/composables/formato'

const d = ref<any>(null)
/** quanto cada local faturou (hoje, ontem, 7 dias, mês, sempre) — 20/12/2026 */
const m = ref<any>(null)
const erro = ref('')
const aviso = ref('')
async function carregar() {
  try {
    const [cardapio, metricas] = await Promise.all([
      chamar<any>('/api/comandas/cardapio'),
      chamar<any>('/api/comandas/gestao/locais').catch(() => null),
    ])
    d.value = cardapio
    m.value = metricas
    erro.value = ''
  } catch (e) { erro.value = mensagemDoErro(e) }
}
onMounted(carregar)
const metrica = (id: string) => m.value?.porPonto?.[id] ?? null
/** a fatia de cada local no faturamento do mês */
const fatia = (id: string) => {
  const t = m.value?.total?.mesCents ?? 0
  return t ? Math.round(((metrica(id)?.mesCents ?? 0) / t) * 100) : 0
}

const editando = ref<{ id?: string; nome: string; ativo: boolean; tudo: boolean; categorias: string[] } | null>(null)
const erroForm = ref('')
const formulario = ref<HTMLElement | null>(null)
function abrir(p?: any) {
  confirmandoExcluir.value = false
  erroForm.value = ''
  editando.value = p
    ? { id: p.id, nome: p.nome, ativo: p.ativo, tudo: !p.categorias, categorias: [...(p.categorias ?? [])] }
    : { nome: '', ativo: true, tudo: false, categorias: [] }
  // o formulário abre no topo da lista: no celular, tocar "Editar" num local lá embaixo não mostrava nada
  nextTick(() => formulario.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}
async function salvar() {
  const e = editando.value
  if (!e) return
  erroForm.value = ''
  try {
    await chamar('/api/comandas/cardapio', { method: 'POST', body: {
      tipo: 'ponto', id: e.id, nome: e.nome, ativo: e.ativo, categorias: e.tudo ? null : e.categorias } })
    aviso.value = e.id ? `${e.nome} atualizado.` : `${e.nome} criado. Já aparece nos tablets.`
    editando.value = null
    await carregar()
  } catch (x) { erroForm.value = mensagemDoErro(x) }
}
// Excluir: 1º toque pede confirmação na própria tela (sem confirm nativo), 2º toque apaga.
// Local sem venda some de vez; com venda o servidor só desativa (relatório antigo preservado).
const confirmandoExcluir = ref(false)
async function excluir() {
  const e = editando.value
  if (!e?.id) return
  if (!confirmandoExcluir.value) { confirmandoExcluir.value = true; return }
  erroForm.value = ''
  try {
    const r = await chamar<any>('/api/comandas/cardapio', { method: 'POST', body: { tipo: 'ponto', id: e.id, excluir: true } })
    aviso.value = r?.apagado ? `${e.nome} excluído.` : `${e.nome} tinha vendas: foi desativado e fica só no histórico.`
    editando.value = null
    await carregar()
  } catch (x) { erroForm.value = mensagemDoErro(x) }
  finally { confirmandoExcluir.value = false }
}
async function alternar(p: any) {
  try {
    await chamar('/api/comandas/cardapio', { method: 'POST', body: { tipo: 'ponto', id: p.id, nome: p.nome, ativo: !p.ativo } })
    await carregar()
  } catch (x) { erro.value = mensagemDoErro(x) }
}
const nomeDaCategoria = (id: string) => d.value?.categorias.find((c: any) => c.id === id)?.nome ?? '—'
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-ink-700">Cada local de venda escolhe o que vende. O tablet de cada local mostra só essas categorias do cardápio.</p>
      <button type="button" data-acao="novo-local" class="btn-primario w-full sm:w-auto" @click="abrir()">+ Novo local de venda</button>
    </div>
    <p v-if="aviso" class="faixa-aviso">{{ aviso }}</p>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>

    <!-- faturamento de todos os locais juntos -->
    <div v-if="m" class="card p-5" data-parte="locais-total">
      <p class="titulo-bloco">Faturamento de todos os locais</p>
      <div class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div><p class="rotulo-kpi">Hoje</p><p class="numero-kpi">{{ reais(m.total.hojeCents) }}</p><p class="text-xs text-ink-600">{{ m.total.pedidosHoje }} pedido(s)</p></div>
        <div><p class="rotulo-kpi">Ontem</p><p class="numero-kpi">{{ reais(m.total.ontemCents) }}</p></div>
        <div><p class="rotulo-kpi">Últimos 7 dias</p><p class="numero-kpi">{{ reais(m.total.seteDiasCents) }}</p></div>
        <div><p class="rotulo-kpi">Este mês</p><p class="numero-kpi">{{ reais(m.total.mesCents) }}</p></div>
        <div><p class="rotulo-kpi">Desde o início</p><p class="numero-kpi">{{ reais(m.total.totalCents) }}</p><p class="text-xs text-ink-600">{{ m.total.pedidos }} pedido(s)</p></div>
      </div>
      <p class="mt-3 text-xs text-ink-600">Vendido = itens lançados, sem os cancelados. Para escolher outras datas e ver dia a dia, abra a aba Vendas.</p>
    </div>

    <!-- formulário -->
    <form v-if="editando" ref="formulario" class="card scroll-mt-20 space-y-4 p-5 ring-2 ring-acao" @submit.prevent="salvar">
      <p class="titulo-bloco">{{ editando.id ? 'Editar local' : 'Novo local de venda' }}</p>
      <label class="block">
        <span class="rotulo">Nome do local</span>
        <input v-model="editando.nome" class="campo text-lg" placeholder="Ex.: Quiosque da Praia" maxlength="60" required>
      </label>
      <div>
        <p class="rotulo">O que este local vende</p>
        <label class="mb-2 flex items-center gap-2 font-semibold"><input v-model="editando.tudo" type="checkbox" class="h-5 w-5"> Vende tudo do cardápio</label>
        <div v-if="!editando.tudo" class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <label v-for="c in d?.categorias" :key="c.id"
                 class="flex min-h-[48px] cursor-pointer items-center gap-2 rounded-card border px-3 text-sm font-semibold"
                 :class="editando.categorias.includes(c.id) ? 'border-acao bg-acao-fraco text-acao' : 'border-linha'">
            <input v-model="editando.categorias" type="checkbox" :value="c.id" class="h-4 w-4"> {{ c.nome }}
          </label>
        </div>
      </div>
      <label v-if="editando.id" class="flex items-center gap-2"><input v-model="editando.ativo" type="checkbox" class="h-5 w-5"> Ativo (aparece nos tablets)</label>
      <p v-if="erroForm" class="faixa-erro">{{ erroForm }}</p>
      <div class="flex gap-2">
        <button type="button" class="btn-secundario flex-1 sm:flex-none" @click="editando = null">Cancelar</button>
        <button type="submit" class="btn-primario flex-1 sm:flex-none">Salvar</button>
        <button v-if="editando.id" type="button" data-acao="excluir-local"
                class="btn-secundario flex-1 sm:ml-auto sm:flex-none" :class="confirmandoExcluir ? 'border-red-600 text-red-700' : ''"
                @click="excluir">{{ confirmandoExcluir ? 'Toque de novo para excluir' : 'Excluir local' }}</button>
      </div>
    </form>

    <!-- lista -->
    <div class="grid gap-3 md:grid-cols-2">
      <article v-for="p in d?.pontos" :key="p.id" class="card space-y-3 p-5" :class="p.ativo ? '' : 'opacity-60'">
        <div class="flex items-start justify-between gap-2">
          <div>
            <p class="titulo text-lg font-bold">{{ p.nome }}</p>
            <p class="text-xs text-ink-600">Criado {{ dataHora(p.criado_em) }}<template v-if="metrica(p.id)?.ultimoPedido"> · último pedido {{ dataHora(metrica(p.id).ultimoPedido) }}</template></p>
          </div>
          <span :class="p.ativo ? 'selo-ok' : 'selo-neutro'">{{ p.ativo ? 'Ativo' : 'Desativado' }}</span>
        </div>
        <div v-if="m" class="grid grid-cols-2 gap-x-3 gap-y-2 rounded-card bg-ink-50 p-3 text-sm sm:grid-cols-4" data-parte="local-metricas">
          <div><p class="text-xs text-ink-600">Hoje</p><p class="font-bold tabular-nums">{{ reais(metrica(p.id)?.hojeCents ?? 0) }}</p><p class="text-xs text-ink-600">{{ metrica(p.id)?.pedidosHoje ?? 0 }} pedido(s)</p></div>
          <div><p class="text-xs text-ink-600">Ontem</p><p class="font-bold tabular-nums">{{ reais(metrica(p.id)?.ontemCents ?? 0) }}</p></div>
          <div><p class="text-xs text-ink-600">7 dias</p><p class="font-bold tabular-nums">{{ reais(metrica(p.id)?.seteDiasCents ?? 0) }}</p></div>
          <div><p class="text-xs text-ink-600">Este mês</p><p class="font-bold tabular-nums">{{ reais(metrica(p.id)?.mesCents ?? 0) }}</p><p class="text-xs text-ink-600">{{ fatia(p.id) }}% do total</p></div>
          <p class="col-span-2 text-xs text-ink-600 sm:col-span-4">Desde o início: <b>{{ reais(metrica(p.id)?.totalCents ?? 0) }}</b> em {{ metrica(p.id)?.pedidos ?? 0 }} pedido(s) · média {{ reais(metrica(p.id)?.mediaPorPedidoCents ?? 0) }} por pedido<template v-if="metrica(p.id)?.cancelados"> · {{ metrica(p.id).cancelados }} item(ns) cancelado(s)</template></p>
        </div>
        <p v-else class="text-xs text-ink-600">{{ p.pedidos }} pedido(s) até hoje</p>
        <div class="flex flex-wrap gap-1.5">
          <span v-if="!p.categorias" class="selo-neutro">Vende tudo</span>
          <span v-for="id in p.categorias ?? []" :key="id" class="selo-neutro">{{ nomeDaCategoria(id) }}</span>
        </div>
        <div class="flex gap-2">
          <button type="button" class="btn-secundario" @click="abrir(p)">Editar</button>
          <button type="button" class="btn-secundario" @click="alternar(p)">{{ p.ativo ? 'Desativar' : 'Reativar' }}</button>
        </div>
      </article>
    </div>
    <p v-if="metrica('sem-local')?.totalCents" class="text-xs text-ink-600">Pedidos sem local (feitos antes de escolher o local na maquininha): {{ reais(metrica('sem-local').hojeCents) }} hoje · {{ reais(metrica('sem-local').totalCents) }} desde o início.</p>
    <p v-if="d && !d.pontos.length" class="card p-8 text-center text-ink-600">Nenhum local ainda. Crie o primeiro.</p>
  </div>
</template>
