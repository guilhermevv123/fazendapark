<script setup lang="ts">
/**
 * Relatórios → Quem pagou (25/12/2026, dono): o nome de cada cliente que já pagou, quando, quanto, como
 * e em qual maquininha. Fica guardado: é só escolher o dia (ou o período). Tocar no nome abre a conta.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import { baixarCsv } from '~/composables/baixarCsv'
import { dataHora, diaLocal, diaLocalMais, reais } from '~/composables/formato'

const de = ref(diaLocal())
const ate = ref(diaLocal())
const forma = ref('')
const busca = ref('')
const d = ref<any>(null)
const erro = ref('')
let vez = 0
async function carregar() {
  const minha = ++vez // trocou o filtro no meio: só vale a última resposta
  try {
    const r = await chamar<any>('/api/comandas/gestao/pagantes', { query: { de: de.value, ate: ate.value, forma: forma.value || undefined, q: busca.value.trim() || undefined } })
    if (minha !== vez) return
    d.value = r
    erro.value = ''
  } catch (e) { if (minha === vez) erro.value = mensagemDoErro(e) }
}
let espera: ReturnType<typeof setTimeout> | undefined
watch([de, ate, forma], carregar, { immediate: true })
watch(busca, () => { clearTimeout(espera); espera = setTimeout(carregar, 350) })
// aberto no caixa o dia todo: o nome entra sozinho quando a pessoa paga
let laco: ReturnType<typeof setInterval> | undefined
onMounted(() => { laco = setInterval(() => { if (ate.value === diaLocal()) carregar() }, 30_000) })
onBeforeUnmount(() => { clearInterval(laco); clearTimeout(espera) })

const PERIODOS = [
  { nome: 'Hoje', de: () => diaLocal(), ate: () => diaLocal() },
  { nome: 'Ontem', de: () => diaLocalMais(-1), ate: () => diaLocalMais(-1) },
  { nome: '7 dias', de: () => diaLocalMais(-6), ate: () => diaLocal() },
]
const FORMA: Record<string, string> = { pix: 'Pix', debito: 'Débito', credito: 'Crédito', dinheiro: 'Dinheiro' }
const texto = (p: any) => p.formas.length === 1 ? FORMA[p.formas[0].forma] ?? p.formas[0].forma
  : p.formas.map((f: any) => `${FORMA[f.forma] ?? f.forma} ${reais(f.valorCents)}`).join(' + ')
const fechada = (p: any) => ['paga', 'paga_depois'].includes(p.situacao)
const real = (c: number) => (c / 100).toFixed(2).replace('.', ',')
function planilha() {
  baixarCsv(`quem-pagou-${de.value}_${ate.value}`, ['Pagou em', 'Nº da conta', 'Nome', 'WhatsApp', 'Forma', 'Valor pago', 'Desconto', 'Recebido em', 'Conta'],
    d.value.pagantes.map((p: any) => [dataHora(p.pagoEm), p.numero, p.nome, p.telefone ?? '', texto(p), real(p.pagoCents), p.descontoCents ? real(p.descontoCents) : '', p.recebeu ?? '', fechada(p) ? 'Paga' : 'Pagou uma parte']))
}
</script>

<template>
  <div class="space-y-4" data-parte="quem-pagou">
    <div class="card space-y-3 p-4">
      <div class="flex flex-wrap items-center gap-2">
        <button v-for="p in PERIODOS" :key="p.nome" type="button" class="chip min-h-[40px]" :class="de === p.de() && ate === p.ate() ? 'chip-ativo' : ''" @click="de = p.de(); ate = p.ate()">{{ p.nome }}</button>
        <label class="flex items-center gap-2"><span class="rotulo m-0">De</span><input v-model="de" type="date" class="campo w-auto"></label>
        <label class="flex items-center gap-2"><span class="rotulo m-0">Até</span><input v-model="ate" type="date" class="campo w-auto"></label>
      </div>
      <div class="flex flex-wrap gap-3">
        <input v-model="busca" class="campo min-w-[220px] flex-1" placeholder="Buscar pelo nome, telefone ou nº da conta" aria-label="Buscar quem pagou">
        <button type="button" class="btn-secundario" :disabled="!d?.pagantes.length" @click="planilha">Baixar planilha</button>
      </div>
      <div class="flex flex-wrap gap-2" role="group" aria-label="Forma de pagamento">
        <button v-for="f in ['', 'pix', 'debito', 'credito', 'dinheiro']" :key="f" type="button" class="chip min-h-[40px]" :class="forma === f ? 'chip-ativo' : ''"
                :data-forma="f || 'todas'" @click="forma = f">{{ f ? FORMA[f] : 'Todas as formas' }}</button>
      </div>
    </div>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>

    <div v-if="d" class="card overflow-x-auto p-5">
      <p class="flex flex-wrap justify-between gap-2 text-sm"><span><b>{{ d.pagantes.length }}</b> {{ d.pagantes.length === 1 ? 'conta com pagamento' : 'contas com pagamento' }}<template v-if="d.pagantes.length >= d.limite"> (as {{ d.limite }} mais recentes)</template></span>
        <span>Total recebido: <b class="text-base tabular-nums">{{ reais(d.totalCents) }}</b></span></p>
      <table v-if="d.pagantes.length" class="mt-3 w-full min-w-[720px] text-sm">
        <thead class="text-left text-ink-600"><tr><th class="py-2">Pagou em</th><th>Nome</th><th>Forma</th><th>Recebido em</th><th class="text-right">Valor pago</th></tr></thead>
        <tbody class="divide-y divide-linha">
          <tr v-for="p in d.pagantes" :key="p.id" class="hover:bg-fundo-cinza">
            <td class="whitespace-nowrap py-2.5 pr-3 tabular-nums">{{ dataHora(p.pagoEm) }}</td>
            <td class="pr-3"><NuxtLink :to="`/admin/comandas/conta/${p.id}`" class="font-semibold text-acao">{{ p.nome }}</NuxtLink>
              <span v-if="!fechada(p)" class="selo-alerta ml-2">Pagou uma parte</span>
              <span class="block text-xs text-ink-600">Conta nº {{ p.numero }}<template v-if="p.telefone"> · {{ p.telefone }}</template></span></td>
            <td class="pr-3">{{ texto(p) }}</td>
            <td class="pr-3 text-ink-700">{{ p.recebeu ?? '—' }}</td>
            <td class="whitespace-nowrap text-right"><b class="tabular-nums">{{ reais(p.pagoCents) }}</b>
              <span v-if="p.descontoCents" class="block text-xs text-ink-600">desconto {{ reais(p.descontoCents) }}</span></td>
          </tr>
        </tbody>
      </table>
      <p v-else class="py-6 text-center text-ink-600">{{ busca || forma ? 'Ninguém com esse filtro.' : 'Ninguém pagou neste período.' }}</p>
    </div>
    <div v-else-if="!erro" class="card h-40 animate-pulse bg-ink-50" />
  </div>
</template>
