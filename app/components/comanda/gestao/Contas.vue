<script setup lang="ts">
/**
 * Contas (055): todas as contas, com busca por nome, telefone, número da conta ou da pulseira.
 * 25/12/2026 (dono, "deixar mais simples para filtrar"): filtros de um toque, e a venda avulsa mostra
 * o que foi vendido e tem o "Tirar" na própria linha (teste ou erro).
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { baixarCsv } from '~/composables/baixarCsv'
import { dataHora, reais } from '~/composables/formato'
import ModalLateral from '~/components/ModalLateral.vue'

const busca = ref('')
const situacao = ref('')
const dia = ref('')
const contas = ref<any[]>([])
const podeTirar = ref(false)
const FILTROS = [{ id: '', nome: 'Todas' }, { id: 'aberta', nome: 'Abertas' }, { id: 'pagas', nome: 'Pagas' },
  { id: 'devendo', nome: 'Não pagas' }, { id: 'canceladas', nome: 'Canceladas' }]
const FORMA: Record<string, string> = { pix: 'Pix', debito: 'Débito', credito: 'Crédito', dinheiro: 'Dinheiro' }
const formas = (f: string | null) => String(f ?? '').split(' + ').map((x) => FORMA[x] ?? x).join(' + ')
const erro = ref('')
let espera: ReturnType<typeof setTimeout> | undefined
let vez = 0
async function carregar() {
  const minha = ++vez // trocar de filtro rápido: só vale a resposta do último toque
  try {
    const r = await chamar<any>('/api/comandas/gestao/contas', { query: { q: busca.value, situacao: situacao.value, dia: dia.value } })
    if (minha !== vez) return
    contas.value = r.contas
    podeTirar.value = !!r.podeTirar
    erro.value = ''
  } catch (e) { if (minha === vez) erro.value = mensagemDoErro(e) }
}

/* tirar a venda de teste sem sair da lista */
const tirando = ref<any>(null)
const motivo = ref('Teste')
const enviando = ref(false)
const erroTirar = ref('')
function abrirTirar(c: any) { tirando.value = c; motivo.value = 'Teste'; erroTirar.value = '' }
async function tirar() {
  if (enviando.value) return
  enviando.value = true
  erroTirar.value = ''
  try {
    await chamar(`/api/comandas/conta/${tirando.value.id}/corrigir`, { method: 'POST', body: { acao: 'tirar_venda', motivo: motivo.value } })
    tirando.value = null
    await carregar()
  } catch (e) { erroTirar.value = mensagemDoErro(e) } finally { enviando.value = false }
}
watch([situacao, dia], carregar, { immediate: true })
watch(busca, () => { clearTimeout(espera); espera = setTimeout(carregar, 300) })
function exportar() {
  baixarCsv('comandas-contas', ['Nº', 'Nome', 'Responsável', 'WhatsApp', 'Aberta', 'Fechada', 'Situação', 'Consumo', 'Pago', 'Falta'],
    contas.value.map((c) => [c.numero, c.nome, c.responsavelNome, c.responsavelTelefone ?? '', dataHora(c.abertaEm), c.fechadaEm ? dataHora(c.fechadaEm) : '',
      c.tirada ? 'Cancelada' : SIT[c.situacao]?.[0] ?? c.situacao, (c.totalCents / 100).toFixed(2).replace('.', ','), (c.pagoCents / 100).toFixed(2).replace('.', ','), (c.faltaCents / 100).toFixed(2).replace('.', ',')]))
}
const SIT: Record<string, [string, string]> = {
  aberta: ['Aberta', 'selo-ok'], paga: ['Paga', 'selo-neutro'], paga_depois: ['Paga depois', 'selo-neutro'],
  nao_paga: ['Não paga', 'selo-erro'], cobrada: ['Cobrada', 'selo-alerta'], perdoada: ['Perdoada', 'selo-neutro'], juntada: ['Juntada', 'selo-neutro'],
}
</script>

<template>
  <div class="space-y-4">
    <div class="card space-y-3 p-4">
      <div class="flex flex-wrap gap-2" role="group" aria-label="Filtrar contas" data-parte="filtros">
        <button v-for="f in FILTROS" :key="f.id" type="button" class="min-h-[44px] rounded-card border px-4 text-sm font-semibold transition"
                :class="situacao === f.id ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-700 hover:bg-ink-50'"
                :aria-pressed="situacao === f.id" :data-filtro="f.id || 'todas'" @click="situacao = f.id">{{ f.nome }}</button>
      </div>
      <div class="flex flex-wrap gap-3">
      <input v-model="busca" class="campo min-w-[220px] flex-1" placeholder="Nome, telefone, nº da conta ou pulseira">
      <input v-model="dia" type="date" class="campo w-auto" title="Dia em que a conta foi aberta">
      <button type="button" class="btn-secundario" :disabled="!contas.length" @click="exportar">Baixar planilha</button>
      </div>
    </div>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>
    <div class="card overflow-x-auto p-5">
      <table class="w-full min-w-[700px] text-sm">
        <thead class="text-left text-ink-600"><tr><th class="py-2">Nº</th><th>Nome</th><th>Responsável</th><th>Aberta</th><th>Situação</th><th class="text-right">Consumo</th><th class="text-right">Falta</th><th v-if="podeTirar"><span class="sr-only">Tirar</span></th></tr></thead>
        <tbody class="divide-y divide-linha">
          <tr v-for="c in contas" :key="c.id" class="hover:bg-fundo-cinza">
            <td class="py-2"><NuxtLink :to="`/admin/comandas/conta/${c.id}`" class="font-semibold text-acao">{{ c.numero }}</NuxtLink></td>
            <td><NuxtLink :to="`/admin/comandas/conta/${c.id}`" class="font-semibold">{{ c.nome }}</NuxtLink></td>
            <td v-if="c.avulsa" class="max-w-[320px] py-2">{{ c.vendido }}<br><span class="text-xs text-ink-600">{{ formas(c.formas) }}</span></td>
            <td v-else>{{ c.responsavelNome }}<br><span class="text-xs text-ink-600">{{ c.responsavelTelefone ?? '—' }}</span></td>
            <td>{{ dataHora(c.abertaEm) }}</td>
            <td><span v-if="c.tirada" class="selo-neutro">Cancelada</span><span v-else :class="SIT[c.situacao]?.[1] ?? 'selo-neutro'">{{ SIT[c.situacao]?.[0] ?? c.situacao }}</span></td>
            <td class="text-right tabular-nums">{{ reais(c.totalCents) }}</td>
            <td class="text-right font-semibold tabular-nums" :class="c.faltaCents > 0 ? 'text-erro' : ''">{{ reais(c.faltaCents) }}</td>
            <td v-if="podeTirar" class="pl-3 text-right">
              <button v-if="c.avulsa && !c.tirada" type="button" data-acao="tirar" class="btn-secundario text-sm text-erro" @click="abrirTirar(c)">Tirar</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="!contas.length" class="py-4 text-center text-ink-600">Nenhuma conta.</p>
    </div>

    <ModalLateral v-if="tirando" titulo="Tirar esta venda da conta" @fechar="tirando = null">
      <form class="space-y-4" @submit.prevent="tirar">
        <div class="rounded-card bg-fundo-cinza p-4">
          <p class="text-sm text-ink-600">Venda nº {{ tirando.numero }} · {{ dataHora(tirando.abertaEm) }}</p>
          <p class="mt-1 font-semibold">{{ tirando.vendido }}</p>
          <p class="titulo mt-1 text-2xl font-bold">{{ reais(tirando.totalCents) }} <span class="text-base font-normal text-ink-600">{{ formas(tirando.formas) }}</span></p>
        </div>
        <p class="faixa-aviso">Use só para teste ou venda errada. Ela sai dos totais e fica em Canceladas. Se alguém pagou de verdade, o dinheiro não volta sozinho.</p>
        <label class="block">
          <span class="rotulo">Motivo (fica registrado)</span>
          <input v-model="motivo" class="campo" required minlength="3">
        </label>
        <p v-if="erroTirar" class="faixa-erro">{{ erroTirar }}</p>
        <div class="flex gap-2">
          <button type="button" class="btn-secundario flex-1" @click="tirando = null">Voltar</button>
          <button type="submit" class="btn-primario flex-1" :disabled="enviando">{{ enviando ? 'Tirando…' : 'Tirar da conta' }}</button>
        </div>
      </form>
    </ModalLateral>
  </div>
</template>
