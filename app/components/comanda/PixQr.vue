<script setup lang="ts">
/**
 * Pix com QR Code na maquininha (25/12/2026, dono): o QR com o valor certo na tela, o cliente paga no
 * banco dele e o pagamento entra sozinho. Usado ao fechar a conta (`pagamento`), ao vender ingresso (`ingresso`) e na venda avulsa (`pedido`). A tela pergunta ao servidor a cada 3 s; se o aparelho desligar,
 * a varredura do servidor registra do mesmo jeito.
 * Sair (Voltar) cancela o QR antes: se o cliente pagou no último instante, volta como pago.
 */
import { chamar, mensagemDoErro, noAppDoTablet } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'
import { svgDoQr } from '~/composables/impressora'

const props = defineProps<{
  valorCents: number
  /** venda avulsa: o pedido inteiro */
  pedido?: Record<string, any>
  /** vender ingresso: a venda inteira (`chave` = a tentativa). Pago, volta o recibo com os ingressos */
  ingresso?: Record<string, any>
  /** fechar a conta: quanto entra em cada uma (`idLocal` = a tentativa, para repetir sem gerar outro QR) */
  pagamento?: { idLocal: string; contas: { id: string; valorCents: number; fechar: boolean }[]; nota?: string }
}>()
const emit = defineEmits<{ pago: [conta: any]; manual: []; voltar: [] }>()

/** anotar o Pix sem o QR é só da gestão (painel); a maquininha espera o Asaas confirmar */
const naGestao = !noAppDoTablet.value && typeof window !== 'undefined' && window.location.pathname.startsWith('/admin/')

const id = ref('')
const svg = ref('')
const erro = ref('')
const fase = ref<'gerando' | 'esperando' | 'vencido' | 'falhou' | 'saindo'>('gerando')
const restam = ref(0)
const semRede = ref(false)
const relogio = computed(() => `${Math.floor(restam.value / 60)}:${String(restam.value % 60).padStart(2, '0')}`)

let venceEm = 0
let vivo = true
let pergunta: ReturnType<typeof setTimeout> | undefined
let tique: ReturnType<typeof setInterval> | undefined

/** devolve true quando a tela já foi resolvida (pago, ou pago com problema) */
function resolvido(r: { situacao: string; erro?: string | null; conta?: any; venda?: any }): boolean {
  if (r.situacao === 'pago') { vivo = false; emit('pago', r.venda ?? r.conta); return true }
  if (r.situacao === 'erro') {
    fase.value = 'falhou'
    erro.value = `O Pix caiu, mas ${props.ingresso ? 'o ingresso não saiu' : 'não entrou na conta'}: ${r.erro ?? 'chame o gerente'}. Não cobre de novo; chame o gerente.`
    return true
  }
  return false
}
async function gerar() {
  clearTimeout(pergunta)
  fase.value = 'gerando'
  erro.value = ''
  svg.value = ''
  try {
    const r = await chamar<any>('/api/comandas/pix', { method: 'POST', body: props.pagamento ? { conta: props.pagamento } : props.ingresso ? { ingresso: props.ingresso, valorCents: props.valorCents } : { pedido: props.pedido, valorCents: props.valorCents }, timeout: 20_000 })
    if (!vivo) { if (r.situacao === 'esperando') chamar(`/api/comandas/pix/${r.id}/cancelar`, { method: 'POST', body: {} }).catch(() => {}); return }
    if (resolvido(r)) return
    id.value = r.id
    svg.value = svgDoQr(r.copiaECola).replace('width:40mm;height:40mm', 'width:100%;height:auto')
    venceEm = Date.now() + r.segundos * 1000
    restam.value = r.segundos
    fase.value = 'esperando'
    perguntar()
  } catch (e) {
    if (!vivo) return
    fase.value = 'falhou'
    erro.value = mensagemDoErro(e, 'Não consegui gerar o QR Code agora.')
  }
}
function perguntar() {
  clearTimeout(pergunta)
  pergunta = setTimeout(async () => {
    if (!vivo || !id.value || !['esperando', 'vencido'].includes(fase.value)) return
    try {
      const r = await chamar<any>(`/api/comandas/pix/${id.value}`, { timeout: 12_000 })
      semRede.value = false
      if (!vivo || !['esperando', 'vencido'].includes(fase.value)) return
      if (resolvido(r)) return
    } catch { semRede.value = true }
    if (vivo) perguntar()
  }, 3000)
}
/** cancela o QR e segue (Voltar, ou registrar sem o QR). Pago no último instante vence. */
async function sair(para: 'voltar' | 'manual') {
  if (fase.value === 'saindo') return
  const antes = fase.value
  if (id.value && antes !== 'falhou') {
    fase.value = 'saindo'
    clearTimeout(pergunta)
    erro.value = ''
    try {
      const r = await chamar<any>(`/api/comandas/pix/${id.value}/cancelar`, { method: 'POST', body: {}, timeout: 20_000 })
      if (resolvido(r)) return
    } catch (e) {
      // sem confirmar o cancelamento, sair podia cobrar duas vezes: fica e deixa tentar de novo
      fase.value = antes
      erro.value = mensagemDoErro(e, 'Não consegui cancelar o QR Code. Tente de novo.')
      perguntar()
      return
    }
  }
  vivo = false
  if (para === 'manual') emit('manual')
  else emit('voltar')
}
function voltarDoTopo(e: Event) {
  e.preventDefault()
  sair('voltar')
}
onMounted(() => {
  window.addEventListener('comanda:voltar-dentro', voltarDoTopo)
  tique = setInterval(() => {
    if (fase.value !== 'esperando') return
    restam.value = Math.max(0, Math.ceil((venceEm - Date.now()) / 1000))
    if (!restam.value) fase.value = 'vencido'
  }, 500)
  gerar()
})
onBeforeUnmount(() => {
  vivo = false
  clearTimeout(pergunta)
  clearInterval(tique)
  window.removeEventListener('comanda:voltar-dentro', voltarDoTopo)
})
</script>

<template>
  <div class="space-y-3" data-parte="pix-qr">
    <div class="card px-4 py-3 text-center">
      <p class="titulo whitespace-nowrap text-[32px] font-bold leading-tight tabular-nums">{{ reais(valorCents) }}</p>

      <p v-if="fase === 'gerando'" class="flex h-[230px] items-center justify-center animate-pulse text-lg font-semibold text-acao">Gerando o QR Code…</p>
      <template v-else-if="svg && fase !== 'vencido' && fase !== 'falhou'">
        <!-- eslint-disable-next-line vue/no-v-html -- SVG montado aqui, só com números -->
        <div class="mx-auto mt-1 w-full max-w-[250px]" :class="fase === 'saindo' ? 'opacity-20' : ''" data-parte="qr" v-html="svg" />
        <p class="mt-1 text-sm text-ink-700">O cliente abre o app do banco dele e lê o QR Code.</p>
      </template>
      <p v-else-if="fase === 'vencido'" class="py-8 text-lg font-semibold">Este QR Code venceu.</p>

      <p v-if="fase === 'esperando'" class="mt-2 flex items-center justify-center gap-2 text-base font-bold text-acao" data-parte="esperando">
        <span class="h-2.5 w-2.5 animate-pulse rounded-full bg-acao" />Esperando o pagamento…
        <span class="font-normal text-ink-600 tabular-nums">{{ relogio }}</span>
      </p>
      <p v-if="fase === 'saindo'" class="mt-2 text-base font-semibold text-ink-700">Cancelando o QR Code…</p>
    </div>

    <p v-if="semRede && fase === 'esperando'" class="faixa-aviso text-sm">Internet fraca. Se o cliente já pagou, aguarde: o pagamento entra sozinho.</p>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>
    <p v-if="!naGestao && fase === 'falhou' && !id" class="text-center text-sm text-ink-700">Se não funcionar, receba no cartão ou no dinheiro, ou chame a gestão.</p>

    <button v-if="fase === 'vencido' || (fase === 'falhou' && !id)" type="button" data-acao="novo-qr" class="btn-primario min-h-[56px] w-full text-lg" @click="gerar">Gerar outro QR Code</button>
    <button v-if="naGestao && fase !== 'gerando' && !(fase === 'falhou' && id)" type="button" data-acao="pix-manual" class="btn-secundario min-h-[48px] w-full text-sm"
            :disabled="fase === 'saindo'" @click="sair('manual')">Já recebi o Pix de outro jeito</button>
    <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[48px] w-full" :disabled="fase === 'saindo'" @click="sair('voltar')">Voltar</button>
  </div>
</template>
