<script setup lang="ts">
/**
 * Fechar conta (055): o cliente paga na MAQUININHA do parque e aqui só se anota como pagou.
 *
 * Aceita dividir (parte no Pix, parte no cartão…) e, no dinheiro, calcula o troco. Recebe uma
 * ou várias contas (o "pagar tudo junto" do grupo): o valor de cada forma é distribuído conta
 * por conta, na ordem, e cada conta fecha com o saldo exato — a pulseira de cada uma é
 * liberada na hora (é o servidor que solta, em `pagar.post.ts`).
 *
 * DIVIDIR A CONTA (01/12, ideia do vídeo da ZIG): a mesa quer rachar. Duas formas:
 *  - em partes iguais: diz quantas pessoas, o sistema mostra quanto cada uma paga (os centavos
 *    que sobram vão para as primeiras);
 *  - cada um paga o que consumiu: marca os itens daquela pessoa e o valor sai somado.
 * Cada pessoa passa o próprio cartão (ou Pix, ou dinheiro com troco) e é registrada NA HORA,
 * sem fechar a conta (`fechar: false`); a última pessoa fecha e solta a pulseira. Se o tablet
 * fechar no meio, o que já foi pago está gravado no servidor: ao voltar, a tela relê o que
 * falta de cada conta (`conferir`).
 */
import { chamar, ehFaltaDeRede, mensagemDoErro, novoIdLocal } from '~/composables/comandaOffline'
import { reais } from '~/composables/formato'
import CampoMoeda from '~/components/CampoMoeda.vue'

interface ContaAPagar { id: string; numero: number; nome: string; faltaCents: number }
/** `inicio`: abre direto num jeito de pagar (o Receber da maquininha tem os botões na tela do resumo) */
const props = defineProps<{ contas: ContaAPagar[]; inicio?: 'junto' | 'iguais' | 'valor' }>()
const emit = defineEmits<{ pago: [resultado: { trocoCents: number; contas: number }]; voltar: [] }>()

type Forma = 'pix' | 'debito' | 'credito' | 'dinheiro'
const FORMAS: { id: Forma; nome: string }[] = [
  { id: 'pix', nome: 'Pix' }, { id: 'debito', nome: 'Débito' }, { id: 'credito', nome: 'Crédito' }, { id: 'dinheiro', nome: 'Dinheiro' },
]
const nomeDaForma = (f: Forma) => FORMAS.find((x) => x.id === f)?.nome ?? f

/** o que ainda falta pagar em cada conta (começa no que a tela anterior mandou; o servidor confirma) */
const restante = ref<Record<string, number>>({})
const total = computed(() => props.contas.reduce((s, c) => s + (restante.value[c.id] ?? 0), 0))
const enviando = ref(false)
const erro = ref('')
const chaveDaParte = ref('')

/** relê do servidor quanto falta em cada conta (a tela anterior pode estar velha, ou a rede caiu no meio) */
async function conferir() {
  for (const c of props.contas) {
    try {
      const r = await chamar<any>(`/api/comandas/conta/${c.id}`)
      const pagavel = ['aberta', 'nao_paga', 'cobrada'].includes(r.conta.situacao)
      restante.value[c.id] = pagavel ? Math.max(0, Number(r.conta.faltaCents)) : 0
    } catch { /* sem rede: fica o que já se sabia */ }
  }
}

/* ------------------------------------------------------------------ pagar tudo de uma vez */

const modo = ref<'junto' | 'dividir'>('junto')
const linhas = ref<{ forma: Forma; valorCents: number; recebidoCents: number }[]>([])
const somado = computed(() => linhas.value.reduce((s, l) => s + l.valorCents, 0))
const falta = computed(() => total.value - somado.value)
const troco = computed(() => linhas.value.filter((l) => l.forma === 'dinheiro')
  .reduce((s, l) => s + Math.max(0, l.recebidoCents - l.valorCents), 0))
const dinheiroCurto = computed(() => linhas.value.some((l) => l.forma === 'dinheiro' && l.recebidoCents > 0 && l.recebidoCents < l.valorCents))

function adicionar(forma: Forma) {
  const resto = Math.max(0, falta.value)
  linhas.value.push({ forma, valorCents: resto, recebidoCents: forma === 'dinheiro' ? resto : 0 })
}

async function confirmar() {
  erro.value = ''
  if (falta.value !== 0) { erro.value = falta.value > 0 ? `Ainda faltam ${reais(falta.value)}.` : `Passou ${reais(-falta.value)} do total.`; return }
  if (dinheiroCurto.value) { erro.value = 'O valor recebido em dinheiro é menor que o valor da parte em dinheiro.'; return }
  enviando.value = true
  // distribui as formas pelas contas, na ordem
  const fila = linhas.value.filter((l) => l.valorCents > 0).map((l) => ({ ...l, resta: l.valorCents }))
  try {
    for (const c of props.contas) {
      let precisa = restante.value[c.id] ?? 0
      const pagamentos: { forma: Forma; valorCents: number; recebidoCents?: number }[] = []
      for (const l of fila) {
        if (!precisa) break
        if (!l.resta) continue
        const v = Math.min(precisa, l.resta)
        l.resta -= v
        precisa -= v
        const p: { forma: Forma; valorCents: number; recebidoCents?: number } = { forma: l.forma, valorCents: v }
        // o dinheiro entregue: a última fatia daquela nota leva o troco
        if (l.forma === 'dinheiro') p.recebidoCents = l.resta === 0 ? v + Math.max(0, l.recebidoCents - l.valorCents) : v
        pagamentos.push(p)
      }
      try {
        await chamar(`/api/comandas/conta/${c.id}/pagar`, { method: 'POST', body: { pagamentos, fechar: true } })
      } catch (e: any) {
        // já paga numa tentativa anterior (a rede caiu no meio do grupo): segue para a próxima
        if (e?.data?.data?.codigo !== 'ja_fechada') throw e
      }
    }
    emit('pago', { trocoCents: troco.value, contas: props.contas.length })
  } catch (e) {
    erro.value = mensagemDoErro(e)
  } finally {
    enviando.value = false
  }
}

/* ------------------------------------------------------------------ dividir a conta */

/** iguais: divide por N · valor: cada pessoa paga o valor que quiser até zerar · itens: marca o que consumiu */
type Jeito = 'iguais' | 'valor' | 'itens'
const jeito = ref<Jeito | null>(null)
const pessoas = ref(2)
const partes = ref<{ n: number; forma: Forma; valorCents: number; trocoCents: number; itens: string }[]>([])
const parte = reactive({ forma: null as Forma | null, valorCents: 0, recebidoCents: 0 })
const ultimoTroco = ref<{ n: number; trocoCents: number } | null>(null)

/** os itens das contas (para o "cada um paga o seu"), e os que já foram pagos nesta divisão */
const itens = ref<{ id: string; nome: string; quantidade: number; subtotalCents: number; conta: string }[]>([])
const itensPagos = ref<string[]>([])
const marcados = ref<string[]>([])
const carregandoItens = ref(false)

const pagoNaDivisao = computed(() => partes.value.reduce((s, p) => s + p.valorCents, 0))
const pessoaDaVez = computed(() => partes.value.length + 1)
const pessoasQueFaltam = computed(() => Math.max(1, pessoas.value - partes.value.length))
/** partes iguais: o que falta dividido por quem falta, arredondado pra cima (os centavos vão nas primeiras) */
const valorDeCada = computed(() => Math.ceil(total.value / pessoasQueFaltam.value))
const itensAbertos = computed(() => itens.value.filter((i) => !itensPagos.value.includes(i.id)))
const somaMarcados = computed(() => itens.value.filter((i) => marcados.value.includes(i.id)).reduce((s, i) => s + i.subtotalCents, 0))
const trocoDaParte = computed(() => parte.forma === 'dinheiro' ? Math.max(0, parte.recebidoCents - parte.valorCents) : 0)
const fechaAgora = computed(() => parte.valorCents > 0 && parte.valorCents === total.value)

function zerarDivisao() {
  jeito.value = null
  pessoas.value = 2
  partes.value = []
  itensPagos.value = []
  marcados.value = []
  ultimoTroco.value = null
  prepararParte()
}
function prepararParte() {
  parte.forma = null
  if (jeito.value === 'itens') {
    marcados.value = []
    parte.valorCents = itensAbertos.value.length ? 0 : total.value
  } else if (jeito.value === 'valor') {
    parte.valorCents = 0
  } else {
    parte.valorCents = valorDeCada.value
  }
  parte.recebidoCents = parte.valorCents
}
watch(pessoas, () => { if (jeito.value === 'iguais') prepararParte() })
watch(marcados, () => {
  if (jeito.value !== 'itens') return
  // marcou tudo o que sobrou: a pessoa paga o resto exato (cobre desconto e o que já foi pago antes)
  const tudo = itensAbertos.value.length > 0 && itensAbertos.value.every((i) => marcados.value.includes(i.id))
  parte.valorCents = tudo ? total.value : Math.min(somaMarcados.value, total.value)
  parte.recebidoCents = parte.valorCents
}, { deep: true })
watch(() => parte.valorCents, (v) => { if (parte.forma !== 'dinheiro' || parte.recebidoCents < v) parte.recebidoCents = v })

function abrirDivisao() {
  erro.value = ''
  linhas.value = []
  modo.value = 'dividir'
}
async function escolherJeito(j: Jeito) {
  jeito.value = j
  if (j === 'itens' && !itens.value.length) {
    carregandoItens.value = true
    try {
      for (const c of props.contas) {
        const r = await chamar<any>(`/api/comandas/conta/${c.id}`)
        for (const i of r.itens ?? []) {
          if (!i.cancelado) itens.value.push({ id: i.id, nome: i.nome, quantidade: i.quantidade, subtotalCents: i.subtotalCents, conta: c.nome })
        }
      }
    } catch (e) {
      erro.value = mensagemDoErro(e, 'Não consegui carregar os itens. Use as partes iguais ou digite o valor.')
    } finally {
      carregandoItens.value = false
    }
  }
  prepararParte()
}
function marcar(id: string) {
  marcados.value = marcados.value.includes(id) ? marcados.value.filter((x) => x !== id) : [...marcados.value, id]
}
function mudarPessoas(d: number) {
  pessoas.value = Math.min(30, Math.max(partes.value.length + 1, 2, pessoas.value + d))
}

async function registrarParte() {
  erro.value = ''
  const valor = parte.valorCents
  if (!parte.forma) { erro.value = 'Escolha como esta pessoa pagou.'; return }
  if (!valor || valor <= 0) { erro.value = 'Digite o valor desta pessoa.'; return }
  if (valor > total.value) { erro.value = `O valor passa do que falta (${reais(total.value)}).`; return }
  if (parte.forma === 'dinheiro' && parte.recebidoCents < valor) { erro.value = 'O valor recebido em dinheiro é menor que o valor da parte.'; return }

  const n = pessoaDaVez.value
  const nomesDosItens = itens.value.filter((i) => marcados.value.includes(i.id)).map((i) => `${i.quantidade}× ${i.nome}`).join(', ')
  const nota = jeito.value === 'iguais'
    ? `Conta dividida em ${pessoas.value} partes iguais — pessoa ${n} de ${pessoas.value}`
    : jeito.value === 'valor'
      ? `Conta dividida por valor — pessoa ${n}`
      : `Conta dividida — pessoa ${n}${nomesDosItens ? `: ${nomesDosItens}` : ''}`
  const forma = parte.forma
  const trocoCents = trocoDaParte.value
  const antes = total.value
  // mesma chave enquanto esta parte não der certo: repetir depois de queda nunca cobra duas vezes
  if (!chaveDaParte.value) chaveDaParte.value = novoIdLocal()
  const chave = chaveDaParte.value
  enviando.value = true
  try {
    // a parte desta pessoa vai preenchendo as contas na ordem; a conta que zera fecha e solta a pulseira
    let resta = valor
    for (const c of props.contas) {
      const r = restante.value[c.id] ?? 0
      if (!r || !resta) continue
      const v = Math.min(r, resta)
      resta -= v
      const p: { forma: Forma; valorCents: number; recebidoCents?: number } = { forma, valorCents: v }
      if (forma === 'dinheiro') p.recebidoCents = resta === 0 ? v + trocoCents : v
      await chamar(`/api/comandas/conta/${c.id}/pagar`, { method: 'POST', body: { pagamentos: [p], fechar: r - v === 0, nota, chave: `${chave}:${forma}:${valor}:${c.id}` } })
      restante.value[c.id] = r - v
    }
  } catch (e) {
    if (ehFaltaDeRede(e)) {
      // a resposta pode ter se perdido com o pagamento já gravado: confere antes de deixar repetir
      await conferir()
      if (antes - total.value >= valor) {
        erro.value = ''
      } else {
        erro.value = 'A internet caiu e não deu para confirmar o pagamento desta pessoa. Toque de novo: o sistema não registra duas vezes.'
        enviando.value = false
        return
      }
    } else {
      erro.value = mensagemDoErro(e)
      await conferir()
      enviando.value = false
      return
    }
  }
  chaveDaParte.value = ''
  partes.value.push({ n, forma, valorCents: valor, trocoCents, itens: nomesDosItens })
  itensPagos.value = [...itensPagos.value, ...marcados.value]
  enviando.value = false
  if (total.value <= 0) {
    emit('pago', { trocoCents, contas: props.contas.length })
    return
  }
  ultimoTroco.value = { n, trocoCents }
  if (jeito.value === 'iguais' && pessoas.value <= partes.value.length) pessoas.value = partes.value.length + 1
  prepararParte()
}
/* ------------------------------------------------------------------ começo (e conta nova na tela) */

watch(() => props.contas, () => {
  restante.value = Object.fromEntries(props.contas.map((c) => [c.id, c.faltaCents]))
  linhas.value = []
  zerarDivisao()
  modo.value = 'junto'
  if (props.inicio === 'iguais' || props.inicio === 'valor') {
    modo.value = 'dividir'
    escolherJeito(props.inicio)
  }
  conferir()
}, { immediate: true })
/** "cada um paga um valor": um toque para a pessoa da vez pagar tudo o que sobrou */
function pagarOResto() {
  parte.valorCents = total.value
  parte.recebidoCents = total.value
}
</script>

<template>
  <div data-parte="pagamento" class="space-y-4">
    <div class="card p-5">
      <p class="rotulo-kpi">{{ partes.length ? 'Falta pagar' : 'Total a pagar' }}</p>
      <p class="numero-kpi mt-1 whitespace-nowrap" :class="reais(total).length > 14 ? 'text-[26px]' : reais(total).length > 11 ? 'text-[32px]' : 'text-[40px]'">{{ reais(total) }}</p>
      <ul v-if="contas.length > 1" class="mt-3 space-y-1 text-sm text-ink-700">
        <li v-for="c in contas" :key="c.id">Conta nº {{ c.numero }} — {{ c.nome }}: <b>{{ reais(restante[c.id] ?? 0) }}</b></li>
      </ul>
      <p class="mt-3 text-sm text-ink-600">Passe na maquininha do parque e marque aqui como o cliente pagou.</p>
    </div>

    <!-- pagar tudo de uma vez × dividir entre as pessoas -->
    <div v-if="!partes.length" class="grid grid-cols-2 gap-2" data-parte="modo">
      <button type="button" class="min-h-[52px] text-base" :class="modo === 'junto' ? 'btn-primario' : 'btn-secundario'"
              @click="modo = 'junto'; erro = ''">Pagar tudo</button>
      <button type="button" data-acao="dividir" class="min-h-[52px] text-base" :class="modo === 'dividir' ? 'btn-primario' : 'btn-secundario'"
              @click="abrirDivisao">Dividir a conta</button>
    </div>

    <!-- ============================================================ PAGAR TUDO -->
    <template v-if="modo === 'junto'">
      <p class="text-sm text-ink-600">Pode juntar mais de uma forma (parte no Pix, parte no cartão).</p>
      <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <button v-for="f in FORMAS" :key="f.id" type="button" class="btn-secundario min-h-[56px] text-base"
                :disabled="falta <= 0" @click="adicionar(f.id)">+ {{ f.nome }}</button>
      </div>

      <div v-for="(l, i) in linhas" :key="i" class="card flex flex-wrap items-end gap-3 p-4">
        <div class="min-w-[110px]">
          <p class="rotulo">Forma</p>
          <p class="titulo text-lg font-semibold">{{ nomeDaForma(l.forma) }}</p>
        </div>
        <label class="flex-1">
          <span class="rotulo">Valor</span>
          <CampoMoeda v-model="l.valorCents" />
        </label>
        <label v-if="l.forma === 'dinheiro'" class="flex-1">
          <span class="rotulo">Recebeu em mãos</span>
          <CampoMoeda v-model="l.recebidoCents" />
        </label>
        <button type="button" class="btn-secundario" @click="linhas.splice(i, 1)">Tirar</button>
      </div>

      <div class="card flex flex-wrap items-center justify-between gap-3 p-4">
        <p :class="falta === 0 ? 'text-ok' : 'text-alerta'" class="titulo text-lg font-semibold">
          {{ falta === 0 ? 'Valor completo ✓' : falta > 0 ? `Falta ${reais(falta)}` : `Passou ${reais(-falta)}` }}
        </p>
        <p v-if="troco > 0" data-parte="troco" class="titulo text-2xl font-bold text-acao">Troco: {{ reais(troco) }}</p>
      </div>

      <p v-if="erro" class="faixa-erro">{{ erro }}</p>
      <!-- no celular, um embaixo do outro (o confirmar em cima): lado a lado, o texto longo
           empurrava a página pra fora da tela (390 px, 01/12) -->
      <div class="flex flex-col-reverse gap-3 sm:flex-row">
        <button type="button" class="btn-secundario min-h-[56px] sm:flex-1" @click="emit('voltar')">Voltar</button>
        <button type="button" data-acao="confirmar-pagamento" class="btn-primario min-h-[56px] whitespace-normal text-lg leading-tight sm:flex-[2]"
                :disabled="enviando || falta !== 0 || !linhas.length" @click="confirmar">
          {{ enviando ? 'Fechando…' : 'Confirmar pagamento e liberar pulseira' }}
        </button>
      </div>
    </template>

    <!-- ============================================================ DIVIDIR: como? -->
    <template v-else-if="!jeito">
      <div class="card space-y-3 p-5" data-parte="dividir-como">
        <p class="titulo-bloco">Como a conta vai ser dividida?</p>
        <button type="button" data-acao="dividir-iguais" class="btn-secundario min-h-[72px] w-full flex-col items-start justify-center gap-0.5 whitespace-normal text-left" @click="escolherJeito('iguais')">
          <span class="block text-lg font-semibold">Em partes iguais</span>
          <span class="block text-sm text-ink-600">Diz quantas pessoas e o sistema mostra quanto cada uma paga.</span>
        </button>
        <button type="button" data-acao="dividir-valor" class="btn-secundario min-h-[72px] w-full flex-col items-start justify-center gap-0.5 whitespace-normal text-left" @click="escolherJeito('valor')">
          <span class="block text-lg font-semibold">Cada um paga um valor</span>
          <span class="block text-sm text-ink-600">Cada pessoa paga quanto quiser, até a conta zerar.</span>
        </button>
        <button type="button" data-acao="dividir-itens" class="btn-secundario min-h-[72px] w-full flex-col items-start justify-center gap-0.5 whitespace-normal text-left" @click="escolherJeito('itens')">
          <span class="block text-lg font-semibold">Cada um paga o que consumiu</span>
          <span class="block text-sm text-ink-600">Marca os itens de cada pessoa e o valor sai somado.</span>
        </button>
      </div>
      <p v-if="erro" class="faixa-erro">{{ erro }}</p>
      <button type="button" class="btn-secundario min-h-[56px] w-full" @click="emit('voltar')">Voltar</button>
    </template>

    <!-- ============================================================ DIVIDIR: uma pessoa por vez -->
    <template v-else>
      <!-- quanto cada um paga (partes iguais) -->
      <div v-if="jeito === 'iguais'" class="card flex flex-wrap items-center justify-between gap-3 p-4" data-parte="pessoas">
        <div>
          <p class="rotulo">Quantas pessoas?</p>
          <div class="mt-1 flex items-center gap-2">
            <button type="button" class="btn-secundario h-12 w-12 text-2xl" aria-label="Menos uma pessoa"
                    :disabled="pessoas <= Math.max(2, partes.length + 1)" @click="mudarPessoas(-1)">−</button>
            <span class="titulo w-12 text-center text-3xl font-bold tabular-nums">{{ pessoas }}</span>
            <button type="button" class="btn-secundario h-12 w-12 text-2xl" aria-label="Mais uma pessoa"
                    :disabled="pessoas >= 30" @click="mudarPessoas(1)">+</button>
          </div>
        </div>
        <div class="ml-auto text-right">
          <p class="rotulo">Cada um paga</p>
          <p class="titulo text-2xl font-bold text-acao">{{ reais(valorDeCada) }}</p>
        </div>
      </div>

      <!-- quem já pagou -->
      <div v-if="partes.length" class="card p-4" data-parte="partes-pagas">
        <p class="titulo-bloco">Já pagaram</p>
        <ul class="mt-2 divide-y divide-linha">
          <li v-for="p in partes" :key="p.n" class="flex items-start justify-between gap-3 py-2">
            <div class="min-w-0">
              <p class="font-semibold">Pessoa {{ p.n }} · {{ nomeDaForma(p.forma) }} <span class="text-ok">✓</span></p>
              <p v-if="p.itens" class="truncate text-xs text-ink-600">{{ p.itens }}</p>
              <p v-if="p.trocoCents" class="text-xs text-ink-600">troco {{ reais(p.trocoCents) }}</p>
            </div>
            <p class="titulo font-semibold tabular-nums">{{ reais(p.valorCents) }}</p>
          </li>
        </ul>
        <p class="mt-2 flex justify-between border-t border-linha pt-2 text-sm"><span>Pago até agora</span><b>{{ reais(pagoNaDivisao) }}</b></p>
      </div>

      <p v-if="ultimoTroco?.trocoCents" class="faixa-aviso text-center text-lg" data-parte="troco-parte">
        Troco da pessoa {{ ultimoTroco.n }}: <b>{{ reais(ultimoTroco.trocoCents) }}</b>
      </p>

      <!-- a pessoa da vez -->
      <div class="card space-y-4 p-4" data-parte="pessoa-da-vez">
        <p class="titulo text-xl font-bold">
          Pessoa {{ pessoaDaVez }}<span v-if="jeito === 'iguais'"> de {{ pessoas }}</span>
        </p>

        <div v-if="jeito === 'itens'">
          <p class="rotulo">O que esta pessoa consumiu</p>
          <p v-if="carregandoItens" class="py-2 text-sm text-ink-600">Carregando os itens…</p>
          <ul v-else-if="itensAbertos.length" class="mt-1 space-y-2">
            <li v-for="i in itensAbertos" :key="i.id">
              <button type="button" class="flex min-h-[52px] w-full items-start gap-2 rounded-lg border px-3 py-2 text-left"
                      :class="marcados.includes(i.id) ? 'border-acao bg-acao-claro' : 'border-linha'" @click="marcar(i.id)">
                <span class="w-5 shrink-0 text-center font-bold text-acao">{{ marcados.includes(i.id) ? '✓' : '○' }}</span>
                <span class="min-w-0 flex-1">
                  <span class="block font-semibold">{{ i.quantidade }}× {{ i.nome }}</span>
                  <span class="mt-0.5 flex items-baseline justify-between gap-2">
                    <span class="min-w-0 text-xs text-ink-600">{{ contas.length > 1 ? i.conta : '' }}</span>
                    <span class="titulo shrink-0 font-semibold tabular-nums">{{ reais(i.subtotalCents) }}</span>
                  </span>
                </span>
              </button>
            </li>
          </ul>
          <p v-else class="py-2 text-sm text-ink-600">Todos os itens já foram pagos. Esta pessoa paga o que sobrou.</p>
        </div>

        <label class="block">
          <span class="rotulo">Valor desta pessoa</span>
          <CampoMoeda v-model="parte.valorCents" />
        </label>
        <div v-if="jeito === 'valor'" class="flex flex-wrap items-center justify-between gap-2" data-parte="valor-livre">
          <p class="text-ink-700">
            <template v-if="parte.valorCents > 0 && parte.valorCents < total">Depois desta pessoa ainda faltam <b>{{ reais(total - parte.valorCents) }}</b></template>
            <template v-else>Falta pagar <b>{{ reais(total) }}</b></template>
          </p>
          <button type="button" data-acao="pagar-o-resto" class="btn-secundario min-h-[48px]" @click="pagarOResto"><span>Pagar o resto (<span class="whitespace-nowrap">{{ reais(total) }}</span>)</span></button>
        </div>

        <div>
          <p class="rotulo">Como pagou</p>
          <div class="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <button v-for="f in FORMAS" :key="f.id" type="button" class="min-h-[52px] text-base"
                    :class="parte.forma === f.id ? 'btn-primario' : 'btn-secundario'" @click="parte.forma = f.id">{{ f.nome }}</button>
          </div>
        </div>

        <div v-if="parte.forma === 'dinheiro'" class="flex flex-wrap items-end gap-3">
          <label class="flex-1">
            <span class="rotulo">Recebeu em mãos</span>
            <CampoMoeda v-model="parte.recebidoCents" />
          </label>
          <p v-if="trocoDaParte > 0" class="titulo pb-2 text-2xl font-bold text-acao">Troco: {{ reais(trocoDaParte) }}</p>
        </div>
      </div>

      <p v-if="erro" class="faixa-erro">{{ erro }}</p>
      <div class="flex flex-col-reverse gap-3 sm:flex-row">
        <button type="button" class="btn-secundario min-h-[56px] whitespace-normal leading-tight sm:flex-1" @click="emit('voltar')">
          {{ partes.length ? 'Sair (o que já foi pago fica registrado)' : 'Voltar' }}
        </button>
        <button type="button" data-acao="registrar-parte" class="btn-primario min-h-[56px] whitespace-normal text-lg leading-tight sm:flex-[2]"
                :disabled="enviando || !parte.forma || parte.valorCents <= 0" @click="registrarParte">
          <template v-if="enviando">Registrando…</template>
          <span v-else-if="fechaAgora">Registrar <span class="whitespace-nowrap">{{ reais(parte.valorCents) }}</span> e liberar pulseira</span>
          <span v-else>Registrar pagamento de <span class="whitespace-nowrap">{{ reais(parte.valorCents) }}</span></span>
        </button>
      </div>
    </template>
  </div>
</template>
