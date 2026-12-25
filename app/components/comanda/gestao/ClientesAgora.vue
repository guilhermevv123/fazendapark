<script setup lang="ts">
/**
 * Ao vivo (24/12/2026, dono: "pelo PC, ver quanto cada pessoa está gastando em tempo real").
 * Todas as contas abertas agora, com o consumo de cada cliente subindo a cada pedido, o que já
 * pagou, o que falta e quanto do limite usou. Atualiza sozinho a cada 10 s (só lê, não mexe
 * em nada). Clicar na linha abre a conta (itens, pagar, trocar pulseira).
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'

const vivo = ref<any>(null)
const erro = ref('')
const atualizadoEm = ref<Date | null>(null)
let laco: ReturnType<typeof setInterval> | undefined
async function carregar() {
  try { vivo.value = await chamar<any>('/api/comandas/gestao/aovivo'); erro.value = ''; atualizadoEm.value = new Date() } catch (e) { erro.value = mensagemDoErro(e) }
}
onMounted(() => { carregar(); laco = setInterval(carregar, 10_000) })
onBeforeUnmount(() => clearInterval(laco))

const busca = ref('')
const ordem = ref<'consumo' | 'recente' | 'antigas' | 'limite'>('consumo')
const ORDENS = [
  { id: 'consumo', nome: 'Maior consumo' },
  { id: 'limite', nome: 'Perto do limite' },
  { id: 'recente', nome: 'Último pedido' },
  { id: 'antigas', nome: 'Abertas há mais tempo' },
] as const
const semAcento = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const usoDoLimite = (c: any) => (c.limiteCents > 0 ? Math.round((c.totalCents / c.limiteCents) * 100) : 0)
const contas = computed(() => {
  const t = semAcento(busca.value.trim())
  const n = busca.value.replace(/\D/g, '')
  let l: any[] = vivo.value?.contas ?? []
  if (t) {
    l = l.filter((c) => semAcento(c.nome).includes(t) || semAcento(c.responsavelNome).includes(t)
      || (n && (String(c.numero) === n || String(c.pulseira ?? '').includes(n) || String(c.responsavelTelefone ?? '').replace(/\D/g, '').includes(n))))
  }
  const ms = (x: string | null) => (x ? new Date(x).getTime() : 0)
  const por: Record<string, (a: any, b: any) => number> = {
    consumo: (a, b) => b.totalCents - a.totalCents,
    limite: (a, b) => usoDoLimite(b) - usoDoLimite(a),
    recente: (a, b) => ms(b.ultimoPedidoEm) - ms(a.ultimoPedidoEm),
    antigas: (a, b) => ms(a.abertaEm) - ms(b.abertaEm),
  }
  return [...l].sort(por[ordem.value])
})
const pctRecebido = computed(() => vivo.value?.hoje.totalCents ? Math.round((vivo.value.hoje.recebidoCents / vivo.value.hoje.totalCents) * 100) : 0)

const ha = (iso: string | null) => {
  if (!iso) return '—'
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  return m < 1 ? 'agora' : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}
const hora = (d: Date | null) => d ? d.toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : ''
</script>

<template>
  <div class="space-y-4">
    <p v-if="erro" class="faixa-erro">{{ erro }} <span class="text-sm font-normal">(tentando de novo a cada 10 s)</span></p>

    <template v-if="vivo">
      <!-- o dia em três números (25/12/2026, dono): total = já recebido + falta receber -->
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-[2fr_1fr_1fr]">
        <div class="card col-span-2 p-5 lg:col-span-1" data-parte="total-do-dia">
          <p class="rotulo-kpi">Total de hoje</p>
          <p class="titulo mt-1 whitespace-nowrap text-4xl font-bold text-ink-900 tabular-nums" data-valor="total">{{ reais(vivo.hoje.totalCents) }}</p>
          <p v-if="vivo.hoje.descontoCents" class="mt-1 text-xs text-ink-600">já com {{ reais(vivo.hoje.descontoCents) }} de desconto</p>
          <div class="mt-3 flex h-3 overflow-hidden rounded-full bg-ink-100" role="img" :aria-label="`${pctRecebido}% já recebido`">
            <div class="bg-success-600" :style="{ width: `${pctRecebido}%` }" />
          </div>
          <div class="mt-3 grid grid-cols-2 gap-3">
            <div>
              <p class="flex items-center gap-1.5 text-sm text-ink-700"><span class="h-2.5 w-2.5 rounded-full bg-success-600" />Já recebido</p>
              <p class="titulo whitespace-nowrap text-xl font-bold text-ok tabular-nums sm:text-2xl" data-valor="recebido">{{ reais(vivo.hoje.recebidoCents) }}</p>
              <p class="text-xs text-ink-600">{{ pctRecebido }}%</p>
            </div>
            <div>
              <p class="flex items-center gap-1.5 text-sm text-ink-700"><span class="h-2.5 w-2.5 rounded-full bg-ink-300" />Falta receber</p>
              <p class="titulo whitespace-nowrap text-xl font-bold text-ink-900 tabular-nums sm:text-2xl" data-valor="falta">{{ reais(vivo.hoje.faltaCents) }}</p>
              <p class="text-xs text-ink-600">{{ vivo.hoje.totalCents ? 100 - pctRecebido : 0 }}%</p>
            </div>
          </div>
        </div>
        <div class="card p-5">
          <p class="rotulo-kpi">Contas abertas</p>
          <p class="numero-kpi mt-1">{{ vivo.totais.abertas }}</p>
          <p class="mt-1 text-xs text-ink-600">{{ vivo.totais.pertoDoLimite }} perto do limite</p>
        </div>
        <div class="card p-5">
          <p class="rotulo-kpi">Pedidos hoje</p>
          <p class="numero-kpi mt-1">{{ vivo.totais.pedidosHoje }}</p>
        </div>
      </div>

      <div class="card space-y-3 p-4">
        <div class="flex flex-wrap items-center gap-3">
          <input v-model="busca" class="campo min-w-[240px] flex-1" placeholder="Buscar por nome, nº da conta, pulseira ou telefone" aria-label="Buscar cliente">
          <span class="flex items-center gap-2 text-xs text-ink-600">
            <span class="h-2.5 w-2.5 animate-pulse rounded-full bg-success-600" /> ao vivo · atualizado {{ hora(atualizadoEm) }}
          </span>
        </div>
        <div class="flex flex-wrap gap-2">
          <button v-for="o in ORDENS" :key="o.id" type="button" class="chip" :class="ordem === o.id ? 'chip-ativo' : ''" @click="ordem = o.id">{{ o.nome }}</button>
        </div>
      </div>

      <div class="card overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full min-w-[900px] text-sm">
            <thead class="bg-fundo-cinza text-left text-xs uppercase tracking-wide text-ink-600">
              <tr>
                <th class="px-5 py-2.5">Cliente</th><th>Responsável</th><th>Pulseira</th><th>Aberta há</th><th>Último pedido</th>
                <th class="text-right">Consumo</th><th class="text-right">Pago</th><th class="text-right">Falta</th><th class="w-40 px-5">Limite</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-linha">
              <tr v-for="c in contas" :key="c.id" class="cursor-pointer hover:bg-ink-50" @click="navigateTo(`/admin/comandas/conta/${c.id}`)">
                <td class="px-5 py-3">
                  <NuxtLink :to="`/admin/comandas/conta/${c.id}`" class="font-semibold text-ink-900 hover:text-acao" @click.stop>{{ c.nome }}</NuxtLink>
                  <span class="block text-xs text-ink-600">conta nº {{ c.numero }}<template v-if="c.menorDeIdade"> · menor de idade</template></span>
                </td>
                <td>{{ c.responsavelNome || '—' }}<span class="block text-xs text-ink-600">{{ c.responsavelTelefone || 'sem telefone' }}</span></td>
                <td class="tabular-nums">{{ c.pulseira ?? '—' }}</td>
                <td>{{ ha(c.abertaEm) }}</td>
                <td>{{ c.ultimoPedidoEm ? `há ${ha(c.ultimoPedidoEm)}` : 'nenhum' }}</td>
                <td class="text-right font-bold tabular-nums">{{ reais(c.totalCents) }}</td>
                <td class="text-right tabular-nums text-ok">{{ c.pagoCents ? reais(c.pagoCents) : '—' }}</td>
                <td class="text-right font-semibold tabular-nums" :class="c.faltaCents ? 'text-ink-900' : 'text-ink-500'">{{ reais(c.faltaCents) }}</td>
                <td class="px-5">
                  <template v-if="c.limiteCents > 0">
                    <div class="h-2 rounded-full bg-ink-100">
                      <div class="h-2 rounded-full" :class="usoDoLimite(c) >= 100 ? 'bg-danger-600' : usoDoLimite(c) >= 80 ? 'bg-alerta' : 'bg-acao'"
                           :style="{ width: `${Math.min(100, usoDoLimite(c))}%` }" />
                    </div>
                    <span class="mt-1 block text-xs text-ink-600">{{ usoDoLimite(c) }}% de {{ reais(c.limiteCents) }}</span>
                  </template>
                  <span v-else class="text-xs text-ink-600">sem limite</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="!contas.length" class="p-8 text-center text-ink-600">{{ busca ? 'Nenhum cliente com essa busca.' : 'Nenhuma conta aberta agora.' }}</p>
      </div>
    </template>
    <div v-else-if="!erro" class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <div v-for="n in 4" :key="n" class="card h-28 animate-pulse bg-ink-50" />
    </div>
  </div>
</template>
