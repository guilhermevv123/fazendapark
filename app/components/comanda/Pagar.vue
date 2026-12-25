<script setup lang="ts">
/**
 * Pagar (055) — o atalho do fim do dia: encosta a pulseira → aparece o resumo de TUDO o que
 * o cliente consumiu (com dia e hora de cada pedido) e o total → marca como pagou na
 * maquininha → a conta fecha e a pulseira fica livre pra outro cliente.
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { subirAoMudar } from '~/composables/topo'
import { chamar, mensagemDoErro, noAppDoTablet, sincronizar } from '~/composables/comandaOffline'
import { dataHora, reais } from '~/composables/formato'
import ComandaDesconto from '~/components/comanda/Desconto.vue'
import ComandaPagamento from '~/components/comanda/Pagamento.vue'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'

type Tela = 'ler' | 'resumo' | 'desconto' | 'pagar' | 'pago'
const tela = ref<Tela>('ler')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
const erro = ref('')
const aviso = ref('')
const dados = ref<any>(null)
const uid = ref('')
const aPagar = ref<any[]>([])
const troco = ref(0)

async function aoLer(lido: string) {
  if (tela.value === 'pagar' || tela.value === 'desconto') return
  erro.value = ''
  aviso.value = ''
  try {
    const r = await chamar<any>(`/api/comandas/pulseira/${encodeURIComponent(lido)}`)
    uid.value = lido
    if (r.tipo !== 'em_uso') {
      bip('erro')
      dados.value = null
      tela.value = 'ler'
      aviso.value = r.tipo === 'bloqueada' ? `Pulseira ${lido} está bloqueada.` : `O cartão ${lido} não está registrado em nenhuma pessoa (ou a conta já foi paga). Nada a pagar.`
      return
    }
    dados.value = await chamar<any>(`/api/comandas/conta/${r.conta.id}`)
    bip('ok')
    tela.value = 'resumo'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  }
}
useLeitorDePulseira(aoLer, computed(() => tela.value !== 'pagar' && tela.value !== 'desconto'))

const conta = computed(() => dados.value?.conta)
const itens = computed(() => (dados.value?.itens ?? []).filter((i: any) => !i.cancelado))
const grupoAberto = computed(() => (dados.value?.grupo ?? []).filter((g: any) => g.id !== conta.value?.id && g.situacao === 'aberta' && g.faltaCents > 0))

/** como vai pagar: tudo de uma vez, dividido igual entre N pessoas, ou cada um paga um valor */
const inicio = ref<'junto' | 'iguais' | 'valor'>('junto')
function irPagar(junto = false, como: 'junto' | 'iguais' | 'valor' = 'junto') {
  inicio.value = como
  const c = conta.value
  aPagar.value = [{ id: c.id, numero: c.numero, nome: c.nome, faltaCents: c.faltaCents },
    ...(junto ? grupoAberto.value.map((g: any) => ({ id: g.id, numero: g.numero, nome: g.nome, faltaCents: g.faltaCents })) : [])]
  pagoCents.value = aPagar.value.reduce((s: number, x: any) => s + x.faltaCents, 0)
  tela.value = 'pagar'
}
async function fecharSemValor() {
  try {
    await chamar(`/api/comandas/conta/${conta.value.id}/pagar`, { method: 'POST', body: { pagamentos: [], fechar: true } })
    troco.value = 0
    pagoCents.value = 0
    tela.value = 'pago'
  } catch (e) { erro.value = mensagemDoErro(e) }
}
function pago(r: { trocoCents: number }) {
  bip('ok')
  troco.value = r.trocoCents
  tela.value = 'pago'
  sincronizar().catch(() => {})
}
/** saiu do pagamento (talvez no meio de uma conta dividida): relê a conta, que pode já ter parte paga */
async function voltarDoPagamento() {
  tela.value = 'resumo'
  try { dados.value = await chamar<any>(`/api/comandas/conta/${conta.value.id}`) } catch { /* fica o que tinha */ }
  if (!['aberta', 'nao_paga', 'cobrada'].includes(conta.value?.situacao)) { troco.value = 0; tela.value = 'pago' }
}
/** desconto dado (ou tirado): relê a conta e volta ao resumo com o total novo */
const consumoCents = computed(() => itens.value.reduce((s: number, i: any) => s + i.subtotalCents, 0))
async function descontoAplicado() {
  bip('ok')
  erro.value = ''
  try { dados.value = await chamar<any>(`/api/comandas/conta/${conta.value.id}`); tela.value = 'resumo' } catch (e) {
    // sem reler, o total da tela estaria velho: manda ler o cartão de novo
    proximo()
    erro.value = mensagemDoErro(e, 'O desconto entrou. Encoste a pulseira de novo para ver o total.')
  }
}
/** via de consumo na impressora da maquininha (APK 1.19+) */
const temImpressora = ref(false)
onMounted(() => { temImpressora.value = mostrarImprimir() })
const imprimindo = ref(false)
const pagoCents = ref(0)
async function imprimir(paga: boolean) {
  const c = conta.value
  if (!c) return
  imprimindo.value = true
  erro.value = ''
  try {
    const extras = [
      ...(c.descontoCents ? [{ rotulo: 'Desconto', valorCents: -c.descontoCents }] : []),
      ...(!paga && c.pagoCents ? [{ rotulo: 'Já pago', valorCents: -c.pagoCents }] : []),
      ...(paga && troco.value ? [{ rotulo: 'Troco', valorCents: troco.value }] : []),
    ]
    await imprimirVia({
      titulo: paga ? 'Comprovante - conta paga' : 'Extrato de consumo',
      conta: c.numero, cliente: c.nome,
      linhas: itens.value.map((i: any) => ({ qtd: i.quantidade, nome: i.nome, valorCents: i.subtotalCents })),
      extras,
      totalRotulo: paga ? 'Total pago' : 'Total a pagar',
      totalCents: paga ? pagoCents.value : c.faltaCents,
    })
  } catch (e) { erro.value = mensagemDoErro(e) } finally { imprimindo.value = false }
}
function proximo() {
  dados.value = null
  aviso.value = ''
  tela.value = 'ler'
}
/* "Voltar" do topo e do Android (21/12/2026, dono): um passo por vez; da leitura vai ao Menu */
function voltarUmPasso(e: Event) {
  if (tela.value === 'ler') return
  e.preventDefault()
  if (tela.value === 'pagar') voltarDoPagamento()
  else if (tela.value === 'desconto') tela.value = 'resumo'
  else proximo()
}
onMounted(() => window.addEventListener('comanda:voltar', voltarUmPasso))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltarUmPasso))
</script>

<template>
  <div class="mx-auto max-w-4xl space-y-4">
    <div v-if="tela === 'ler'">
      <h1 class="titulo text-2xl font-bold">Pagar</h1>
      <p class="text-sm text-ink-600">Encoste a pulseira para ver tudo o que o cliente consumiu e fechar a conta.</p>
    </div>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>
    <a v-if="erro && erro.includes('conquistapark.com.br/app')" href="https://www.conquistapark.com.br/app" class="btn-primario flex min-h-[52px] w-full items-center justify-center">Baixar o app novo</a>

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

    <!-- RESUMO -->
    <section v-else-if="tela === 'resumo' && conta" class="space-y-4">
      <div class="card p-5">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div class="min-w-0">
            <p class="text-sm font-semibold text-ink-600">Conta nº {{ conta.numero }} · pulseira {{ uid }}</p>
            <p class="titulo line-clamp-2 text-3xl font-bold">{{ conta.nome }}</p>
            <p v-if="conta.nome !== conta.responsavelNome" class="truncate text-ink-700">grupo de <b>{{ conta.responsavelNome }}</b></p>
            <p class="text-sm text-ink-600">Aberta {{ dataHora(conta.abertaEm) }}</p>
          </div>
          <span v-if="conta.situacao !== 'aberta'" class="selo-alerta">{{ conta.situacao }}</span>
        </div>
      </div>

      <div class="card p-5">
        <p class="titulo-bloco">O que foi consumido</p>
        <ul class="mt-2 divide-y divide-linha">
          <li v-for="i in itens" :key="i.id" class="flex items-start justify-between gap-3 py-2.5">
            <div class="min-w-0">
              <p class="font-semibold">{{ i.quantidade }}× {{ i.nome }}</p>
              <p class="text-xs text-ink-600">{{ dataHora(i.feitoEm) }}<span v-if="i.cliente"> · para {{ i.cliente }}</span><span v-if="i.mesa"> · {{ i.mesa }}</span><span v-if="i.ponto" class="whitespace-nowrap"> · {{ i.ponto }}</span></p>
            </div>
            <p class="titulo font-semibold tabular-nums">{{ reais(i.subtotalCents) }}</p>
          </li>
        </ul>
        <p v-if="!itens.length" class="py-3 text-sm text-ink-600">Nenhum consumo nesta conta.</p>
        <div class="mt-3 space-y-1 border-t border-linha pt-3">
          <p v-if="conta.descontoCents" class="flex justify-between gap-3 text-ok"><span>Desconto</span><span class="tabular-nums">− {{ reais(conta.descontoCents) }}</span></p>
          <p v-if="conta.pagoCents" class="flex justify-between gap-3 text-ink-700"><span>Já pago</span><span class="tabular-nums">− {{ reais(conta.pagoCents) }}</span></p>
          <p class="flex flex-wrap items-baseline justify-between gap-x-3"><span class="text-lg font-semibold">Total a pagar</span><span class="titulo ml-auto text-4xl font-bold text-acao tabular-nums">{{ reais(conta.faltaCents) }}</span></p>
        </div>
      </div>

      <div v-if="grupoAberto.length" class="faixa-aviso">
        O grupo tem mais {{ grupoAberto.length }} conta(s) aberta(s): {{ grupoAberto.map((g: any) => `${g.nome} (${reais(g.faltaCents)})`).join(', ') }}.
      </div>

      <template v-if="conta.situacao === 'aberta'">
        <div v-if="!dados.pode.fechar" class="faixa-aviso">Para fechar, mande o cliente ao caixa.</div>
        <div v-else class="space-y-2">
          <button v-if="dados.pode.gerente && (conta.faltaCents > 0 || conta.descontoCents)" type="button" data-acao="desconto" class="btn-secundario min-h-[52px] w-full text-base" @click="erro = ''; tela = 'desconto'">
            {{ conta.descontoCents ? `Mudar desconto (${reais(conta.descontoCents)})` : 'Dar desconto (R$ ou %)' }}
          </button>
          <button v-if="conta.faltaCents > 0" type="button" data-acao="pagar" class="btn-primario min-h-[60px] w-full whitespace-nowrap text-xl" @click="irPagar(false)">Pagar tudo · {{ reais(conta.faltaCents) }}</button>
          <button v-else type="button" class="btn-primario min-h-[60px] w-full text-lg" @click="fecharSemValor">Fechar conta (nada a pagar)</button>
          <template v-if="conta.faltaCents > 0">
            <p class="pt-1 text-center text-xs font-semibold uppercase tracking-wide text-ink-600">ou dividir a conta</p>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" data-acao="dividir-iguais" class="btn-secundario flex min-h-[68px] flex-col items-center justify-center gap-0.5 whitespace-normal px-2 py-2 text-center leading-tight" @click="irPagar(false, 'iguais')">
                <span class="block text-base font-bold">Dividir igual</span>
                <span class="block text-[11px] font-normal text-ink-600">mesmo valor para cada um</span>
              </button>
              <button type="button" data-acao="dividir-valor" class="btn-secundario flex min-h-[68px] flex-col items-center justify-center gap-0.5 whitespace-normal px-2 py-2 text-center leading-tight" @click="irPagar(false, 'valor')">
                <span class="block text-base font-bold">Cada um paga um valor</span>
                <span class="block text-[11px] font-normal text-ink-600">cada pessoa um pedaço</span>
              </button>
            </div>
          </template>
          <button v-if="grupoAberto.length" type="button" class="btn-secundario min-h-[52px] w-full" @click="irPagar(true)">Pagar o grupo todo junto</button>
          <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[52px] w-full text-lg" @click="proximo">Voltar</button>
        </div>
      </template>
      <button v-if="temImpressora" type="button" data-acao="imprimir-extrato" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimir(false)">
        {{ imprimindo ? 'Imprimindo…' : 'Imprimir extrato' }}
      </button>
      <!-- o Voltar de baixo só quando a grade de cima (conta aberta e pode fechar) não tem o dela: antes apareciam dois -->
      <button v-if="!noAppDoTablet && (conta.situacao !== 'aberta' || !dados.pode.fechar)" type="button" class="btn-secundario min-h-[56px] w-full" @click="proximo">Voltar</button>
    </section>

    <!-- DESCONTO (antes de pagar) -->
    <ComandaDesconto v-else-if="tela === 'desconto' && conta" :conta-id="conta.id" :consumo-cents="consumoCents" :desconto-cents="conta.descontoCents ?? 0"
                     :pago-cents="conta.pagoCents" @aplicado="descontoAplicado" @voltar="tela = 'resumo'" />

    <!-- PAGAR -->
    <ComandaPagamento v-else-if="tela === 'pagar'" :contas="aPagar" :inicio="inicio" @pago="pago" @voltar="voltarDoPagamento" />

    <!-- PAGO -->
    <section v-else-if="tela === 'pago'" class="space-y-4">
      <div class="card p-8 text-center">
        <div class="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
          <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
        </div>
        <p class="titulo mt-3 text-3xl font-bold">Conta paga</p>
        <div v-if="troco" class="mt-3 rounded-xl bg-success-100 px-4 py-4" data-parte="devolva-troco">
          <p class="text-lg font-semibold">Devolva de troco</p>
          <p class="titulo whitespace-nowrap font-bold text-ok tabular-nums" :class="troco >= 10000 ? 'text-3xl' : 'text-5xl'">{{ reais(troco) }}</p>
        </div>
        <p class="mt-2 text-lg">Pulseira liberada — pode recolher e usar em outro cliente.</p>
      </div>
      <button v-if="temImpressora && conta" type="button" data-acao="imprimir-comprovante" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimir(true)">
        {{ imprimindo ? 'Imprimindo…' : 'Imprimir comprovante' }}
      </button>
      <button type="button" class="btn-primario min-h-[64px] w-full text-xl" @click="proximo">Próximo cliente</button>
    </section>
  </div>
</template>
