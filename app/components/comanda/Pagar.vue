<script setup lang="ts">
/**
 * Pagar (055) — o atalho do fim do dia: encosta a pulseira → aparece o resumo de TUDO o que
 * o cliente consumiu (com dia e hora de cada pedido) e o total → marca como pagou na
 * maquininha → a conta fecha e a pulseira fica livre pra outro cliente.
 *
 * JUNTAR COMANDAS (25/12/2026, dono: "juntar 2, 3 comandas, paga tudo de uma vez"): encosta os outros
 * cartões e paga a soma. As contas continuam separadas no sistema; cada uma recebe a parte dela e fecha.
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { subirAoMudar } from '~/composables/topo'
import { chamar, mensagemDoErro, noAppDoTablet, sincronizar } from '~/composables/comandaOffline'
import { dataHora, reais } from '~/composables/formato'
import ComandaDesconto from '~/components/comanda/Desconto.vue'
import ComandaPagamento from '~/components/comanda/Pagamento.vue'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'

type Tela = 'ler' | 'resumo' | 'juntar' | 'desconto' | 'pagar' | 'pago'
const tela = ref<Tela>('ler')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
const erro = ref('')
const aviso = ref('')
const dados = ref<any>(null)
const uid = ref('')
const aPagar = ref<any[]>([])
const troco = ref(0)

/** as outras comandas que vão ser pagas junto (cada uma como veio de `conta/<id>`, com o cartão lido) */
const juntas = ref<any[]>([])
async function aoLer(lido: string) {
  if (tela.value === 'pagar' || tela.value === 'desconto') return
  erro.value = ''
  aviso.value = ''
  // já juntando: o cartão encostado entra na soma (não troca de cliente)
  const juntando = !!conta.value && (tela.value === 'juntar' || (tela.value === 'resumo' && juntas.value.length > 0))
  try {
    const r = await chamar<any>(`/api/comandas/pulseira/${encodeURIComponent(lido)}`)
    if (juntando) return await juntarLida(r, lido)
    juntas.value = []
    uid.value = lido
    if (r.tipo !== 'em_uso') {
      bip('erro')
      dados.value = null
      tela.value = 'ler'
      aviso.value = semConta(r.tipo, lido)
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
const semConta = (tipo: string, lido: string) => tipo === 'bloqueada' ? `Pulseira ${lido} está bloqueada.`
  : `O cartão ${lido} não está registrado em nenhuma pessoa (ou a conta já foi paga). Nada a pagar.`
async function juntarLida(r: any, lido: string) {
  const recusar = (m: string) => { bip('erro'); aviso.value = m }
  if (r.tipo !== 'em_uso') return recusar(semConta(r.tipo, lido))
  if (r.conta.id === conta.value.id || juntas.value.some((x) => x.conta.id === r.conta.id)) return recusar('Esta comanda já está na lista. Encoste outro cartão.')
  const nova = await chamar<any>(`/api/comandas/conta/${r.conta.id}`)
  if (nova.conta.situacao !== 'aberta' || nova.conta.faltaCents <= 0) return recusar(`A comanda de ${nova.conta.nome} não tem nada a pagar.`)
  // dois toques do mesmo cartão enquanto a conta carregava
  if (juntas.value.some((x) => x.conta.id === nova.conta.id)) return
  juntas.value.push({ ...nova, uid: lido })
  bip('ok')
}
function tirarJunta(id: string) { aviso.value = ''; juntas.value = juntas.value.filter((x) => x.conta.id !== id) }
const validos = (d: any) => (d?.itens ?? []).filter((i: any) => !i.cancelado)
const totalJunto = computed(() => (conta.value?.faltaCents ?? 0) + juntas.value.reduce((s, x) => s + x.conta.faltaCents, 0))
useLeitorDePulseira(aoLer, computed(() => tela.value !== 'pagar' && tela.value !== 'desconto'))

const conta = computed(() => dados.value?.conta)
const itens = computed(() => validos(dados.value))
const grupoAberto = computed(() => (dados.value?.grupo ?? []).filter((g: any) => g.id !== conta.value?.id && !juntas.value.some((x) => x.conta.id === g.id) && g.situacao === 'aberta' && g.faltaCents > 0))

/** como vai pagar: tudo de uma vez, dividido igual entre N pessoas, ou cada um paga um valor */
const inicio = ref<'junto' | 'iguais' | 'valor'>('junto')
function irPagar(como: 'junto' | 'iguais' | 'valor' = 'junto') {
  inicio.value = como
  aviso.value = ''
  aPagar.value = [dados.value, ...juntas.value].map(({ conta: c }: any) => ({ id: c.id, numero: c.numero, nome: c.nome, faltaCents: c.faltaCents }))
  pagoCents.value = totalJunto.value
  tela.value = 'pagar'
}
/** as contas do mesmo ingresso/família entram na soma sem precisar encostar os cartões */
async function juntarGrupo() {
  erro.value = ''
  try {
    for (const g of [...grupoAberto.value]) {
      const x = await chamar<any>(`/api/comandas/conta/${g.id}`)
      if (x.conta.situacao === 'aberta' && x.conta.faltaCents > 0 && !juntas.value.some((y) => y.conta.id === g.id)) juntas.value.push({ ...x, uid: x.conta.pulseira ?? '' })
    }
  } catch (e) { erro.value = mensagemDoErro(e) }
}
async function fecharSemValor() {
  try {
    await chamar(`/api/comandas/conta/${conta.value.id}/pagar`, { method: 'POST', body: { pagamentos: [], fechar: true } })
    troco.value = 0
    pagoCents.value = 0
    aPagar.value = []
    tela.value = 'pago'
  } catch (e) { erro.value = mensagemDoErro(e) }
}
async function pago(r: { trocoCents: number }) {
  bip('ok')
  // comanda que entrou na soma já zerada (desconto de 100%): fecha também, senão o cartão ficava preso
  for (const c of aPagar.value.filter((x) => x.faltaCents <= 0)) {
    await chamar(`/api/comandas/conta/${c.id}/pagar`, { method: 'POST', body: { pagamentos: [], fechar: true } })
      .catch((e) => { erro.value = `A conta ${c.numero} ficou aberta: ${mensagemDoErro(e)}` })
  }
  troco.value = r.trocoCents
  tela.value = 'pago'
  sincronizar().catch(() => {})
}
/** saiu do pagamento (talvez no meio de uma conta dividida): relê a conta, que pode já ter parte paga */
async function voltarDoPagamento() {
  tela.value = 'resumo'
  const reler = async (d: any) => { try { return { ...(await chamar<any>(`/api/comandas/conta/${d.conta.id}`)), uid: d.uid } } catch { return d /* fica o que tinha */ } }
  const [primeira, ...outras] = await Promise.all([{ ...dados.value, uid: uid.value }, ...juntas.value].map(reler))
  const devendo = (d: any) => ['aberta', 'nao_paga', 'cobrada'].includes(d.conta.situacao)
  const restam = [primeira, ...outras].filter(devendo)
  if (!restam.length) { dados.value = primeira; troco.value = 0; tela.value = 'pago'; return }
  // a primeira pode ter sido paga no meio da divisão: a próxima que ainda deve toma o lugar dela
  dados.value = restam[0]
  uid.value = restam[0].uid
  juntas.value = restam.slice(1).filter((d: any) => d.conta.faltaCents > 0)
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
    const todas = [dados.value, ...juntas.value]
    const soma = (k: string) => todas.reduce((s: number, d: any) => s + Number(d.conta[k] ?? 0), 0)
    const extras = [
      ...(soma('descontoCents') ? [{ rotulo: 'Desconto', valorCents: -soma('descontoCents') }] : []),
      ...(!paga && soma('pagoCents') ? [{ rotulo: 'Já pago', valorCents: -soma('pagoCents') }] : []),
      ...(paga && troco.value ? [{ rotulo: 'Troco', valorCents: troco.value }] : []),
    ]
    await imprimirVia({
      titulo: paga ? 'Comprovante - conta paga' : 'Extrato de consumo',
      conta: c.numero, cliente: juntas.value.length ? `${c.nome} + ${juntas.value.map((x) => `nº ${x.conta.numero}`).join(', ')}` : c.nome,
      linhas: todas.flatMap(validos).map((i: any) => ({ qtd: i.quantidade, nome: i.nome, valorCents: i.subtotalCents })),
      extras,
      totalRotulo: paga ? 'Total pago' : 'Total a pagar',
      totalCents: paga ? pagoCents.value : totalJunto.value,
    })
  } catch (e) { erro.value = mensagemDoErro(e) } finally { imprimindo.value = false }
}
function proximo() {
  dados.value = null
  juntas.value = []
  aPagar.value = []
  aviso.value = ''
  tela.value = 'ler'
}
/* "Voltar" do topo e do Android (21/12/2026, dono): um passo por vez; da leitura vai ao Menu */
function voltarUmPasso(e: Event) {
  if (tela.value === 'ler') return
  e.preventDefault()
  if (tela.value === 'pagar') voltarDoPagamento()
  else if (tela.value === 'desconto' || tela.value === 'juntar') { aviso.value = ''; tela.value = 'resumo' }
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
          <p class="flex flex-wrap items-baseline justify-between gap-x-3"><span class="text-lg font-semibold">{{ juntas.length ? 'Total desta comanda' : 'Total a pagar' }}</span><span class="titulo ml-auto text-4xl font-bold text-acao tabular-nums">{{ reais(conta.faltaCents) }}</span></p>
        </div>
      </div>

      <!-- as outras comandas da soma -->
      <div v-if="juntas.length" class="card p-5" data-parte="juntas">
        <p class="titulo-bloco">Pagando junto</p>
        <ul class="mt-2 divide-y divide-linha">
          <li v-for="x in juntas" :key="x.conta.id" class="py-2.5">
            <p class="flex items-baseline justify-between gap-3"><span class="min-w-0 truncate font-semibold">{{ x.conta.nome }}</span><b class="shrink-0 tabular-nums">{{ reais(x.conta.faltaCents) }}</b></p>
            <p class="flex items-start justify-between gap-3 text-xs text-ink-600">
              <span class="min-w-0">Conta nº {{ x.conta.numero }} · {{ validos(x).map((i: any) => `${i.quantidade}× ${i.nome}`).join(', ') }}</span>
              <button type="button" data-acao="tirar-junta" class="shrink-0 px-1 text-sm font-semibold text-erro underline" @click="tirarJunta(x.conta.id)">Tirar</button>
            </p>
          </li>
        </ul>
        <p class="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 border-t border-linha pt-3"><span class="text-lg font-semibold">Total das {{ juntas.length + 1 }} comandas</span><span class="titulo ml-auto text-4xl font-bold text-acao tabular-nums" data-parte="total-junto">{{ reais(totalJunto) }}</span></p>
      </div>
      <p v-if="aviso" class="faixa-aviso text-center text-base">{{ aviso }}</p>

      <div v-if="grupoAberto.length" class="faixa-aviso">
        O grupo tem mais {{ grupoAberto.length }} conta(s) aberta(s): {{ grupoAberto.map((g: any) => `${g.nome} (${reais(g.faltaCents)})`).join(', ') }}.
      </div>

      <template v-if="conta.situacao === 'aberta'">
        <div v-if="!dados.pode.fechar" class="faixa-aviso">Para fechar, mande o cliente ao caixa.</div>
        <div v-else class="space-y-2">
          <button v-if="dados.pode.gerente && (conta.faltaCents > 0 || conta.descontoCents)" type="button" data-acao="desconto" class="btn-secundario min-h-[52px] w-full text-base" @click="erro = ''; tela = 'desconto'">
            {{ conta.descontoCents ? `Mudar desconto (${reais(conta.descontoCents)})` : juntas.length ? `Desconto na conta nº ${conta.numero}` : 'Dar desconto (R$ ou %)' }}
          </button>
          <button v-if="conta.faltaCents > 0 || juntas.length" type="button" data-acao="juntar" class="btn-secundario min-h-[52px] w-full text-base" @click="erro = ''; aviso = ''; tela = 'juntar'">+ Juntar outra comanda</button>
          <button v-if="totalJunto > 0" type="button" data-acao="pagar" class="btn-primario min-h-[60px] w-full whitespace-nowrap text-xl" @click="irPagar()">Pagar tudo · {{ reais(totalJunto) }}</button>
          <button v-else type="button" class="btn-primario min-h-[60px] w-full text-lg" @click="fecharSemValor">Fechar conta (nada a pagar)</button>
          <template v-if="totalJunto > 0">
            <p class="pt-1 text-center text-xs font-semibold uppercase tracking-wide text-ink-600">ou dividir a conta</p>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" data-acao="dividir-iguais" class="btn-secundario flex min-h-[68px] flex-col items-center justify-center gap-0.5 whitespace-normal px-2 py-2 text-center leading-tight" @click="irPagar('iguais')">
                <span class="block text-base font-bold">Dividir igual</span>
                <span class="block text-[11px] font-normal text-ink-600">mesmo valor para cada um</span>
              </button>
              <button type="button" data-acao="dividir-valor" class="btn-secundario flex min-h-[68px] flex-col items-center justify-center gap-0.5 whitespace-normal px-2 py-2 text-center leading-tight" @click="irPagar('valor')">
                <span class="block text-base font-bold">Cada um paga um valor</span>
                <span class="block text-[11px] font-normal text-ink-600">cada pessoa um pedaço</span>
              </button>
            </div>
          </template>
          <button v-if="grupoAberto.length" type="button" class="btn-secundario min-h-[52px] w-full" @click="juntarGrupo">Juntar o grupo todo</button>
          <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[52px] w-full text-lg" @click="proximo">Voltar</button>
        </div>
      </template>
      <button v-if="temImpressora" type="button" data-acao="imprimir-extrato" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimir(false)">
        {{ imprimindo ? 'Imprimindo…' : 'Imprimir extrato' }}
      </button>
      <!-- o Voltar de baixo só quando a grade de cima (conta aberta e pode fechar) não tem o dela: antes apareciam dois -->
      <button v-if="!noAppDoTablet && (conta.situacao !== 'aberta' || !dados.pode.fechar)" type="button" class="btn-secundario min-h-[56px] w-full" @click="proximo">Voltar</button>
    </section>

    <!-- JUNTAR: encosta os outros cartões, um atrás do outro -->
    <section v-else-if="tela === 'juntar' && conta" class="space-y-3" data-parte="juntar">
      <div class="card flex flex-col items-center gap-2 px-4 py-5 text-center">
        <div class="flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-xl font-bold">{{ juntas.length ? 'Encoste mais um cartão, se tiver' : 'Encoste o cartão da outra comanda' }}</p>
      </div>
      <p v-if="aviso" class="faixa-aviso text-center text-base">{{ aviso }}</p>
      <div class="card px-4 py-3">
        <ul class="divide-y divide-linha">
          <li class="flex items-baseline justify-between gap-3 py-2"><span class="min-w-0 truncate font-semibold">{{ conta.nome }}</span><b class="shrink-0 tabular-nums">{{ reais(conta.faltaCents) }}</b></li>
          <li v-for="x in juntas" :key="x.conta.id" class="flex items-center justify-between gap-2 py-1.5">
            <span class="min-w-0 flex-1 truncate font-semibold">{{ x.conta.nome }}</span>
            <b class="shrink-0 tabular-nums">{{ reais(x.conta.faltaCents) }}</b>
            <button type="button" class="h-9 w-9 shrink-0 text-lg font-bold text-erro" :aria-label="`Tirar ${x.conta.nome}`" @click="tirarJunta(x.conta.id)">✕</button>
          </li>
        </ul>
        <p class="flex items-baseline justify-between border-t border-ink-300 pt-2"><span class="text-lg font-bold">TOTAL</span><span class="titulo whitespace-nowrap text-3xl font-bold text-acao tabular-nums">{{ reais(totalJunto) }}</span></p>
      </div>
      <button type="button" data-acao="juntar-pronto" class="btn-primario min-h-[56px] w-full text-lg" :disabled="!juntas.length" @click="aviso = ''; tela = 'resumo'">{{ juntas.length ? `Pronto · ${juntas.length + 1} comandas` : 'Esperando o cartão…' }}</button>
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[48px] w-full" @click="aviso = ''; tela = 'resumo'">Voltar</button>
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
        <p class="titulo mt-3 text-3xl font-bold">{{ aPagar.length > 1 ? `${aPagar.length} comandas pagas` : 'Conta paga' }}</p>
        <div v-if="troco" class="mt-3 rounded-xl bg-success-100 px-4 py-4" data-parte="devolva-troco">
          <p class="text-lg font-semibold">Devolva de troco</p>
          <p class="titulo whitespace-nowrap font-bold text-ok tabular-nums" :class="troco >= 10000 ? 'text-3xl' : 'text-5xl'">{{ reais(troco) }}</p>
        </div>
        <p class="mt-2 text-lg">{{ aPagar.length > 1 ? 'Os cartões estão livres' : 'Pulseira liberada' }} — pode recolher e usar em outro cliente.</p>
      </div>
      <button v-if="temImpressora && conta" type="button" data-acao="imprimir-comprovante" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimir(true)">
        {{ imprimindo ? 'Imprimindo…' : 'Imprimir comprovante' }}
      </button>
      <button type="button" class="btn-primario min-h-[64px] w-full text-xl" @click="proximo">Próximo cliente</button>
    </section>
  </div>
</template>
