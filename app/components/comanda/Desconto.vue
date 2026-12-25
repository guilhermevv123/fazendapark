<script setup lang="ts">
/**
 * Desconto na conta antes de pagar (25/12/2026, dono): em reais ou em porcentagem, com o quanto fica
 * a pagar aparecendo na hora. O servidor refaz a conta e guarda quem deu (`corrigir`, ação
 * `desconto_conta`). Aplicar de novo TROCA o desconto anterior, nunca soma.
 */
import { chamar, mensagemDoErro, noAppDoTablet } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'

const props = defineProps<{
  contaId: string
  /** o consumo sem o desconto da conta */
  consumoCents: number
  descontoCents: number
  pagoCents: number
}>()
const emit = defineEmits<{ aplicado: []; voltar: [] }>()

const tipo = ref<'reais' | 'porcento'>('reais')
/** centavos no R$; número inteiro no % */
const digitado = ref(0)
const erro = ref('')
const enviando = ref(false)

const maximo = computed(() => Math.max(0, props.consumoCents - props.pagoCents))
const novo = computed(() => tipo.value === 'reais' ? digitado.value : Math.round(props.consumoCents * digitado.value / 100))
const passou = computed(() => novo.value > maximo.value)
const aPagar = computed(() => Math.max(0, maximo.value - novo.value))

function mudar(t: 'reais' | 'porcento') { tipo.value = t; digitado.value = 0; erro.value = '' }
function tecla(t: string) {
  erro.value = ''
  let v = digitado.value
  if (t === 'apagar') v = Math.floor(v / 10)
  else if (t === '00') v = v * 100
  else v = v * 10 + Number(t)
  if (v > (tipo.value === 'porcento' ? 100 : 99_999_999)) return
  digitado.value = v
}
async function aplicar(tirar = false) {
  if (enviando.value) return
  enviando.value = true
  erro.value = ''
  try {
    const valor = tirar ? { descontoCents: 0 } : tipo.value === 'porcento' ? { percentual: digitado.value } : { descontoCents: digitado.value }
    const motivo = tirar ? 'Desconto retirado antes de pagar' : tipo.value === 'porcento' ? `${digitado.value}% antes de pagar` : 'Desconto antes de pagar'
    await chamar(`/api/comandas/conta/${props.contaId}/corrigir`, { method: 'POST', body: { acao: 'desconto_conta', motivo, ...valor } })
    emit('aplicado')
  } catch (e) { erro.value = mensagemDoErro(e, 'Não consegui aplicar. Confira a internet e tente de novo.') } finally { enviando.value = false }
}
</script>

<template>
  <section class="space-y-3" data-parte="desconto">
    <div class="card space-y-3 px-4 py-3">
      <div class="grid grid-cols-2 gap-2">
        <button type="button" data-tipo="reais" class="min-h-[48px] text-base font-semibold" :aria-pressed="tipo === 'reais'"
                :class="tipo === 'reais' ? 'btn-primario' : 'btn-secundario'" @click="mudar('reais')">Em reais (R$)</button>
        <button type="button" data-tipo="porcento" class="min-h-[48px] text-base font-semibold" :aria-pressed="tipo === 'porcento'"
                :class="tipo === 'porcento' ? 'btn-primario' : 'btn-secundario'" @click="mudar('porcento')">Em % </button>
      </div>
      <div class="space-y-1 rounded-xl px-4 py-3" :class="digitado && !passou ? 'bg-success-100' : 'bg-fundo-cinza'">
        <p class="flex items-baseline justify-between"><span>Consumo</span><b class="whitespace-nowrap tabular-nums">{{ reais(consumoCents) }}</b></p>
        <p v-if="pagoCents" class="flex items-baseline justify-between"><span>Já pago</span><b class="whitespace-nowrap tabular-nums">− {{ reais(pagoCents) }}</b></p>
        <p class="flex items-baseline justify-between"><span>Desconto<template v-if="tipo === 'porcento'"> de <b class="text-acao">{{ digitado }}%</b></template></span>
          <b class="titulo whitespace-nowrap text-2xl text-acao tabular-nums" data-parte="valor-desconto">− {{ reais(novo) }}</b></p>
        <p v-if="passou" class="border-t border-ink-300 pt-2 text-center font-semibold text-erro">O máximo é {{ reais(maximo) }}</p>
        <p v-else class="flex items-baseline justify-between border-t border-ink-300 pt-2">
          <span class="text-lg font-bold">A PAGAR</span>
          <span class="titulo whitespace-nowrap text-3xl font-bold text-ok tabular-nums" data-parte="fica-a-pagar">{{ reais(aPagar) }}</span>
        </p>
      </div>
      <div class="grid grid-cols-3 gap-2" data-parte="teclado-desconto">
        <button v-for="t in ['1', '2', '3', '4', '5', '6', '7', '8', '9']" :key="t" type="button"
                class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl font-bold" @click="tecla(t)">{{ t }}</button>
        <button type="button" class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl font-bold" @click="tecla('00')">00</button>
        <button type="button" class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl font-bold" @click="tecla('0')">0</button>
        <button type="button" class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl" aria-label="Apagar" @click="tecla('apagar')">⌫</button>
      </div>
    </div>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>
    <button type="button" data-acao="aplicar-desconto" class="btn-primario min-h-[56px] w-full text-lg" :disabled="enviando || !digitado || passou" @click="aplicar()">
      {{ enviando ? 'Aplicando…' : digitado ? 'Aplicar desconto' : tipo === 'porcento' ? 'Digite a porcentagem' : 'Digite: 5-00 = R$ 5,00' }}
    </button>
    <button v-if="descontoCents" type="button" data-acao="tirar-desconto" class="btn-secundario min-h-[48px] w-full text-erro" :disabled="enviando" @click="aplicar(true)">Tirar o desconto de {{ reais(descontoCents) }}</button>
    <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[48px] w-full" @click="emit('voltar')">Voltar</button>
  </section>
</template>
