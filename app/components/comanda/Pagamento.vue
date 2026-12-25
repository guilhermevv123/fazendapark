<script setup lang="ts">
/**
 * Fechar conta (055): o cliente paga e aqui só se anota COMO pagou.
 *
 * Três jeitos (20/12, refeito para a tela da maquininha, 360 × 640 — o dono achou a versão
 * anterior desorganizada):
 *  - PAGAR TUDO: escolhe a forma (Pix, Débito, Crédito, Dinheiro) e confirma. Dinheiro pergunta
 *    "Precisa de troco?" (25/12/2026, dono): Não = valor certinho; Sim = quanto o cliente entregou,
 *    e a tela mostra total, entregue e o troco.
 *    Pix mostra o QR Code do Asaas (25/12/2026, dono) e o pagamento entra sozinho quando cai.
 *  - DIVIDIR IGUAL: diz quantas pessoas; cada uma paga a parte dela (os centavos que sobram vão
 *    nas primeiras e a última paga o resto exato).
 *  - CADA UM PAGA UM VALOR: digita no teclado da própria tela (o do Android cobria metade dela)
 *    quanto esta pessoa paga, depois a forma. Serve também para "metade no Pix, metade no cartão".
 *  - (só no computador) CADA UM PAGA O QUE CONSUMIU: marca os itens daquela pessoa.
 *
 * Toda parte — inclusive o "pagar tudo", que é uma parte só — vai pelo mesmo caminho: uma
 * chamada por conta com chave de repetição (`chave`), então repetir depois de uma queda de rede
 * nunca registra duas vezes. A conta que zera fecha e solta a pulseira (o servidor solta, em
 * `pagar.post.ts`). Se o aparelho fechar no meio, o já pago está gravado: ao voltar, `conferir`
 * relê o que falta.
 */
import { chamar, ehFaltaDeRede, mensagemDoErro, noAppDoTablet, novoIdLocal } from '~/composables/comandaOffline'
import { subirAoMudar } from '~/composables/topo'
import { reais } from '~/composables/formato'
import ComandaPixQr from '~/components/comanda/PixQr.vue'

interface ContaAPagar { id: string; numero: number; nome: string; faltaCents: number }
/** `inicio`: abre direto num jeito (o Receber da maquininha já escolheu no resumo) */
/**
 * `pagarCom` (20/12/2026, venda sem cartão): quem chama grava o pagamento do seu jeito (a venda
 * sem cartão grava pedido + pagamento numa chamada só). Só serve com `inicio: 'junto'` (paga tudo).
 */
const props = defineProps<{
  contas: ContaAPagar[]; inicio?: 'junto' | 'iguais' | 'valor'
  pagarCom?: (p: { forma: Forma; valorCents: number; recebidoCents?: number }, chave: string) => Promise<void>
  /** 25/12/2026: escolher Pix não registra nada, só avisa (`pixQr`): quem chama mostra o QR Code */
  pixComQr?: boolean
}>()
const emit = defineEmits<{ pago: [resultado: { trocoCents: number; contas: number }]; voltar: []; pixQr: [] }>()

type Forma = 'pix' | 'debito' | 'credito' | 'dinheiro'
const FORMAS: { id: Forma; nome: string }[] = [
  { id: 'pix', nome: 'Pix' }, { id: 'debito', nome: 'Débito' }, { id: 'credito', nome: 'Crédito' }, { id: 'dinheiro', nome: 'Dinheiro' },
]
const nomeDaForma = (f: Forma) => FORMAS.find((x) => x.id === f)?.nome ?? f

/** o que ainda falta pagar em cada conta (começa no que a tela anterior mandou; o servidor confirma) */
const restante = ref<Record<string, number>>({})
const total = computed(() => props.contas.reduce((s, c) => s + (restante.value[c.id] ?? 0), 0))
const totalDoComeco = ref(0)
const enviando = ref(false)
const erro = ref('')
const chaveDaParte = ref('')

/** relê do servidor quanto falta em cada conta (a tela anterior pode estar velha, ou a rede caiu no meio) */
async function conferir() {
  if (props.pagarCom) return // venda sem cartão: a conta ainda não existe no servidor
  for (const c of props.contas) {
    try {
      const r = await chamar<any>(`/api/comandas/conta/${c.id}`)
      const pagavel = ['aberta', 'nao_paga', 'cobrada'].includes(r.conta.situacao)
      restante.value[c.id] = pagavel ? Math.max(0, Number(r.conta.faltaCents)) : 0
    } catch { /* sem rede: fica o que já se sabia */ }
  }
}

/* ------------------------------------------------------------------ jeito e etapa */

type Jeito = 'junto' | 'iguais' | 'valor' | 'itens'
const jeito = ref<Jeito>('junto')
/** no computador (sem `inicio`): a tela "como dividir?" */
const escolhendo = ref(false)
/** 'valor' = digitando quanto esta pessoa paga (ou marcando itens); 'forma' = escolhendo como pagou */
const etapa = ref<'valor' | 'forma'>('forma')
subirAoMudar(etapa) // cada passo começa do topo (24/12/2026)
const dividindo = computed(() => jeito.value !== 'junto')

const pessoas = ref(2)
const partes = ref<{ n: number; forma: Forma; valorCents: number; trocoCents: number; itens: string }[]>([])
const forma = ref<Forma | null>(null)
const valorCents = ref(0)
const recebidoCents = ref(0)
const digitandoRecebido = ref(false)
/** "Precisa de troco?" — null = ainda não respondeu (o botão de confirmar espera) */
const querTroco = ref<boolean | null>(null)
/** os botões do fim da tela: na maquininha (360×640) o troco e o Confirmar ficavam fora da vista */
const botoes = ref<HTMLElement | null>(null)
function mostrarBotoes() { nextTick(() => botoes.value?.scrollIntoView({ block: 'end', behavior: 'smooth' })) }
const ultimoTroco = ref<{ n: number; trocoCents: number } | null>(null)
const avisoTeclado = ref('')

/** os itens das contas (para o "cada um paga o que consumiu"), e os já pagos nesta divisão */
const itens = ref<{ id: string; nome: string; quantidade: number; subtotalCents: number; conta: string }[]>([])
const itensPagos = ref<string[]>([])
const marcados = ref<string[]>([])
const carregandoItens = ref(false)

const pagoNaDivisao = computed(() => partes.value.reduce((s, p) => s + p.valorCents, 0))
const pessoaDaVez = computed(() => partes.value.length + 1)
const pessoasQueFaltam = computed(() => Math.max(1, pessoas.value - partes.value.length))
/** partes iguais: o que falta dividido por quem falta, arredondado pra cima (a última paga o resto exato) */
const valorDeCada = computed(() => Math.ceil(total.value / pessoasQueFaltam.value))
const itensAbertos = computed(() => itens.value.filter((i) => !itensPagos.value.includes(i.id)))
const somaMarcados = computed(() => itens.value.filter((i) => marcados.value.includes(i.id)).reduce((s, i) => s + i.subtotalCents, 0))

/** quanto ESTA pessoa (ou o cliente, no pagar tudo) paga agora */
const valorDaVez = computed(() => {
  if (jeito.value === 'junto') return total.value
  if (jeito.value === 'iguais') return Math.min(valorDeCada.value, total.value)
  return valorCents.value
})
const trocoCents = computed(() => forma.value === 'dinheiro' ? Math.max(0, recebidoCents.value - valorDaVez.value) : 0)
const recebidoCurto = computed(() => forma.value === 'dinheiro' && recebidoCents.value < valorDaVez.value)
const fechaAgora = computed(() => valorDaVez.value > 0 && valorDaVez.value >= total.value)
const progresso = computed(() => {
  const base = totalDoComeco.value || total.value
  return base ? Math.min(100, Math.round((pagoNaDivisao.value / base) * 100)) : 0
})
const tamanhoDoTotal = computed(() => {
  const n = reais(total.value).length
  return n > 14 ? 'text-[26px]' : n > 11 ? 'text-[30px]' : 'text-[36px]'
})

function prepararParte() {
  forma.value = null
  recebidoCents.value = 0
  digitandoRecebido.value = false
  querTroco.value = null
  avisoTeclado.value = ''
  marcados.value = []
  valorCents.value = 0
  etapa.value = jeito.value === 'valor' ? 'valor' : 'forma'
  if (jeito.value === 'itens') {
    if (itensAbertos.value.length) etapa.value = 'valor'
    else valorCents.value = total.value
  }
}
function zerarDivisao() {
  pessoas.value = 2
  partes.value = []
  itensPagos.value = []
  ultimoTroco.value = null
  prepararParte()
}
watch(marcados, () => {
  if (jeito.value !== 'itens') return
  // marcou tudo o que sobrou: a pessoa paga o resto exato (cobre desconto e o que já foi pago antes)
  const tudo = itensAbertos.value.length > 0 && itensAbertos.value.every((i) => marcados.value.includes(i.id))
  valorCents.value = tudo ? total.value : Math.min(somaMarcados.value, total.value)
}, { deep: true })
// o valor da vez mudou (mais pessoas, outro valor): sem troco, o entregue é sempre o valor certinho
watch(valorDaVez, (v) => { if (forma.value === 'dinheiro' && querTroco.value !== true) recebidoCents.value = v })

async function escolherJeito(j: Jeito) {
  erro.value = ''
  escolhendo.value = false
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
      erro.value = mensagemDoErro(e, 'Não consegui carregar os itens. Use as partes iguais ou o valor.')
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
function escolherForma(f: Forma) {
  erro.value = ''
  forma.value = f
  digitandoRecebido.value = false
  querTroco.value = null
  recebidoCents.value = f === 'dinheiro' ? valorDaVez.value : 0
  if (f === 'dinheiro') mostrarBotoes()
}
function responderTroco(sim: boolean) {
  erro.value = ''
  if (sim && querTroco.value) return // tocar em "Sim" de novo não apaga o que já foi digitado
  querTroco.value = sim
  digitandoRecebido.value = sim // só digitar, sem notas prontas (dono, 25/12/2026)
  recebidoCents.value = sim ? 0 : valorDaVez.value
  mostrarBotoes()
}

/** teclado da tela: digita em centavos ("1-2-5-0" = R$ 12,50) — no valor da pessoa ou no dinheiro recebido */
function tecla(t: string) {
  avisoTeclado.value = ''
  const alvo = digitandoRecebido.value ? recebidoCents : valorCents
  let v = alvo.value
  if (t === 'apagar') v = Math.floor(v / 10)
  else if (t === 'limpar') v = 0
  else if (t === '00') v = v * 100
  else v = v * 10 + Number(t)
  if (v > 99_999_999) return
  if (!digitandoRecebido.value && v > total.value) {
    avisoTeclado.value = `O máximo é o que falta: ${reais(total.value)}`
    return
  }
  alvo.value = v
}
function continuarParaForma() {
  erro.value = ''
  if (valorCents.value <= 0) { erro.value = jeito.value === 'itens' ? 'Marque o que esta pessoa consumiu.' : 'Digite o valor desta pessoa.'; return }
  etapa.value = 'forma'
}

/* ------------------------------------------------------------------ registrar */

/** o QR Code na tela: o que será pago em cada conta (null = sem QR) */
const pixAberto = ref<{ pagamento: { idLocal: string; contas: { id: string; valorCents: number; fechar: boolean }[]; nota?: string }
  valorCents: number; n: number; nomesDosItens: string } | null>(null)
function abrirQr(valor: number, n: number, nota: string | undefined, nomesDosItens: string) {
  let resta = valor
  const contas: { id: string; valorCents: number; fechar: boolean }[] = []
  for (const c of props.contas) {
    const r = restante.value[c.id] ?? 0
    if (!r || !resta) continue
    const v = Math.min(r, resta)
    resta -= v
    contas.push({ id: c.id, valorCents: v, fechar: v === r })
  }
  pixAberto.value = { pagamento: { idLocal: chaveDaParte.value, contas, nota }, valorCents: valor, n, nomesDosItens }
}
/** o Asaas confirmou: o servidor já gravou o pagamento (e fechou a conta que zerou) */
async function pixCaiu() {
  const p = pixAberto.value
  if (!p) return
  for (const c of p.pagamento.contas) restante.value[c.id] = Math.max(0, (restante.value[c.id] ?? 0) - c.valorCents)
  await conferir() // o cliente pode ter consumido com o QR na tela: aí sobra o que falta
  pixAberto.value = null
  terminarParte(p.n, 'pix', p.valorCents, 0, p.nomesDosItens)
}
/** saiu do QR: a conta pode ter mudado enquanto ele estava na tela */
function fecharQr() { pixAberto.value = null; conferir() }

/** `semQr`: o Pix já foi recebido de outro jeito, só anota */
async function registrar(semQr = false) {
  erro.value = ''
  const valor = valorDaVez.value
  const f = forma.value
  if (!f) { erro.value = 'Escolha como pagou.'; return }
  if (f === 'pix' && props.pixComQr) { emit('pixQr'); return }
  if (!valor || valor <= 0) { erro.value = 'Não há valor a pagar.'; return }
  if (valor > total.value) { erro.value = `O valor passa do que falta (${reais(total.value)}).`; return }
  if (f === 'dinheiro' && querTroco.value === null) { erro.value = 'Responda se precisa de troco.'; return }
  if (recebidoCurto.value) { erro.value = 'O dinheiro recebido é menor que o valor.'; return }

  const n = pessoaDaVez.value
  const nomesDosItens = itens.value.filter((i) => marcados.value.includes(i.id)).map((i) => `${i.quantidade}× ${i.nome}`).join(', ')
  const nota = jeito.value === 'iguais'
    ? `Conta dividida em ${pessoas.value} partes iguais — pessoa ${n} de ${pessoas.value}`
    : jeito.value === 'valor'
      ? `Conta dividida por valor — pessoa ${n}`
      : jeito.value === 'itens'
        ? `Conta dividida — pessoa ${n}${nomesDosItens ? `: ${nomesDosItens}` : ''}`
        : undefined
  const troco = trocoCents.value
  const antes = total.value
  // mesma chave enquanto esta parte não der certo: repetir depois de queda nunca cobra duas vezes
  if (!chaveDaParte.value) chaveDaParte.value = novoIdLocal()
  const chave = chaveDaParte.value
  if (f === 'pix' && !props.pagarCom && !semQr) { abrirQr(valor, n, nota, nomesDosItens); return }
  enviando.value = true
  try {
    // o valor vai preenchendo as contas na ordem; a conta que zera fecha e solta a pulseira
    let resta = valor
    for (const c of props.contas) {
      const r = restante.value[c.id] ?? 0
      if (!r || !resta) continue
      const v = Math.min(r, resta)
      resta -= v
      const p: { forma: Forma; valorCents: number; recebidoCents?: number } = { forma: f, valorCents: v }
      if (f === 'dinheiro') p.recebidoCents = resta === 0 ? v + troco : v
      try {
        if (props.pagarCom) { await props.pagarCom(p, chave); restante.value[c.id] = r - v; continue }
        await chamar(`/api/comandas/conta/${c.id}/pagar`, { method: 'POST', body: { pagamentos: [p], fechar: r - v === 0, nota, chave: `${chave}:${f}:${valor}:${c.id}` } })
      } catch (e: any) {
        // já fechada numa tentativa anterior (a rede caiu no meio de um grupo): segue
        if (e?.data?.data?.codigo !== 'ja_fechada') throw e
      }
      restante.value[c.id] = r - v
    }
  } catch (e) {
    if (ehFaltaDeRede(e)) {
      // a resposta pode ter se perdido com o pagamento já gravado: confere antes de deixar repetir
      await conferir()
      if (antes - total.value < valor) {
        erro.value = 'A internet caiu e não deu para confirmar. Toque de novo: o sistema não registra duas vezes.'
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
  enviando.value = false
  terminarParte(n, f, valor, troco, nomesDosItens)
}
/** esta parte está paga: fecha a tela (não falta nada) ou passa para a próxima pessoa */
function terminarParte(n: number, f: Forma, valor: number, troco: number, nomesDosItens: string) {
  chaveDaParte.value = ''
  if (total.value <= 0) {
    emit('pago', { trocoCents: troco, contas: props.contas.length })
    return
  }
  partes.value.push({ n, forma: f, valorCents: valor, trocoCents: troco, itens: nomesDosItens })
  itensPagos.value = [...itensPagos.value, ...marcados.value]
  ultimoTroco.value = troco ? { n, trocoCents: troco } : null
  if (jeito.value === 'iguais' && pessoas.value <= partes.value.length) pessoas.value = partes.value.length + 1
  prepararParte()
}

/** Voltar: da forma para o valor (quando a pessoa digitou o valor), senão sai da tela */
function voltar() {
  erro.value = ''
  if (querTroco.value) { querTroco.value = null; digitandoRecebido.value = false; recebidoCents.value = valorDaVez.value; return } // do teclado para a pergunta
  if (etapa.value === 'forma' && (jeito.value === 'valor' || (jeito.value === 'itens' && itensAbertos.value.length))) {
    etapa.value = 'valor'
    forma.value = null
    digitandoRecebido.value = false
    return
  }
  if (escolhendo.value) { escolhendo.value = false; return }
  if (!props.inicio && dividindo.value && !partes.value.length) { jeito.value = 'junto'; prepararParte(); return }
  emit('voltar')
}
/*
 * "Voltar" do topo do app (21/12/2026, dono: nada repetido): o pagamento trata o passo dele primeiro
 * (valor → forma, dividir…) e só no fim avisa a tela de fora. O app avisa a tela de dentro primeiro
 * (`comanda:voltar-dentro`, Comandas.vue), pra tela de fora (Pagar, Atender) não voltar junto.
 */
function voltarDoTopo(e: Event) {
  if (pixAberto.value) return // o QR trata o Voltar dele (cancela o QR antes de sair)
  e.preventDefault()
  // registrando o pagamento: sair agora perdia a resposta e um 2º recebimento entrava em dobro (auditoria 24/12)
  if (enviando.value) return
  voltar()
}
onMounted(() => window.addEventListener('comanda:voltar-dentro', voltarDoTopo))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar-dentro', voltarDoTopo))

/* ------------------------------------------------------------------ começo (e conta nova na tela) */

watch(() => props.contas, () => {
  restante.value = Object.fromEntries(props.contas.map((c) => [c.id, c.faltaCents]))
  totalDoComeco.value = props.contas.reduce((s, c) => s + c.faltaCents, 0)
  escolhendo.value = false
  jeito.value = props.inicio ?? 'junto'
  zerarDivisao()
  conferir()
}, { immediate: true })

const tituloDaVez = computed(() => {
  if (jeito.value === 'junto') return 'Como o cliente pagou?'
  return jeito.value === 'iguais' ? `Pessoa ${pessoaDaVez.value} de ${pessoas.value}` : `Pessoa ${pessoaDaVez.value}`
})
/** o botão: a ação em cima, o valor embaixo (numa linha só cada, sem quebrar no meio) */
const textoDoBotao = computed(() => {
  if (enviando.value) return { acao: 'Registrando…', valor: '' }
  if (!forma.value) return { acao: 'Escolha como pagou', valor: '' }
  if (forma.value === 'dinheiro' && querTroco.value === null) return { acao: 'Precisa de troco?', valor: 'toque em Não ou Sim' }
  if (forma.value === 'dinheiro' && querTroco.value && !recebidoCents.value) return { acao: 'Quanto o cliente entregou?', valor: 'digite no teclado' }
  const valor = `${reais(valorDaVez.value)} no ${nomeDaForma(forma.value)}`
  if (forma.value === 'pix' && (props.pixComQr || !props.pagarCom)) return { acao: 'Mostrar o QR Code', valor }
  if (fechaAgora.value) return { acao: props.pagarCom ? 'Confirmar pagamento' : 'Confirmar e fechar a conta', valor }
  return { acao: `Registrar pessoa ${pessoaDaVez.value}`, valor }
})
</script>

<template>
  <!-- PIX: o QR Code no lugar da tela, até o dinheiro cair (ou voltar) -->
  <ComandaPixQr v-if="pixAberto" :pagamento="pixAberto.pagamento" :valor-cents="pixAberto.valorCents"
                @pago="pixCaiu" @manual="pixAberto = null; registrar(true)" @voltar="fecharQr" />
  <div v-else data-parte="pagamento" class="space-y-3">
    <!-- quanto falta -->
    <div class="card px-4 py-3" data-parte="falta">
      <div class="flex items-baseline justify-between gap-2">
        <p class="rotulo-kpi">{{ partes.length ? 'Falta pagar' : 'Total da conta' }}</p>
        <p v-if="partes.length" class="whitespace-nowrap text-xs text-ink-600">já pago <b class="tabular-nums">{{ reais(pagoNaDivisao) }}</b></p>
      </div>
      <p class="numero-kpi mt-1 whitespace-nowrap font-bold" :class="tamanhoDoTotal">{{ reais(total) }}</p>
      <div v-if="partes.length" class="mt-2 h-1.5 overflow-hidden rounded-full bg-linha">
        <div class="h-full rounded-full bg-acao transition-all" :style="{ width: `${progresso}%` }" />
      </div>
      <ul v-if="contas.length > 1" class="mt-2 space-y-0.5 text-sm text-ink-700">
        <li v-for="c in contas" :key="c.id" class="flex justify-between gap-2">
          <span class="min-w-0 truncate">Nº {{ c.numero }} · {{ c.nome }}</span>
          <b class="shrink-0 tabular-nums">{{ reais(restante[c.id] ?? 0) }}</b>
        </li>
      </ul>
    </div>

    <!-- computador: pagar tudo × dividir (na maquininha o resumo já escolheu) -->
    <div v-if="!inicio && !partes.length && !escolhendo" class="grid grid-cols-2 gap-2" data-parte="modo">
      <button type="button" class="min-h-[48px] text-base" :class="jeito === 'junto' ? 'btn-primario' : 'btn-secundario'"
              @click="jeito = 'junto'; prepararParte(); erro = ''">Pagar tudo</button>
      <button type="button" data-acao="dividir" class="min-h-[48px] text-base" :class="dividindo ? 'btn-primario' : 'btn-secundario'"
              @click="escolhendo = true; erro = ''">Dividir a conta</button>
    </div>

    <!-- ============================================================ DIVIDIR: como? (computador) -->
    <template v-if="escolhendo">
      <div class="card space-y-2 p-4" data-parte="dividir-como">
        <p class="titulo-bloco">Como dividir?</p>
        <button v-for="o in [
                  { j: 'iguais', t: 'Dividir igual', d: 'Diz quantas pessoas e cada uma paga a mesma parte.' },
                  { j: 'valor', t: 'Cada um paga um valor', d: 'Cada pessoa paga quanto quiser até zerar.' },
                  { j: 'itens', t: 'Cada um paga o que consumiu', d: 'Marca os itens de cada pessoa.' },
                ]" :key="o.j" type="button" :data-acao="`dividir-${o.j}`"
                class="btn-secundario flex min-h-[64px] w-full flex-col items-start justify-center gap-0.5 whitespace-normal px-4 text-left"
                @click="escolherJeito(o.j as Jeito)">
          <span class="block text-base font-semibold">{{ o.t }}</span>
          <span class="block text-xs font-normal text-ink-600">{{ o.d }}</span>
        </button>
      </div>
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[52px] w-full" @click="voltar">Voltar</button>
    </template>

    <template v-else>
      <!-- partes iguais: quantas pessoas -->
      <div v-if="jeito === 'iguais'" class="card px-4 py-3" data-parte="pessoas">
        <p class="rotulo">Dividir entre quantas pessoas?</p>
        <div class="mt-1.5 flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5">
            <button type="button" class="btn-secundario h-12 w-12 shrink-0 p-0 text-2xl" aria-label="Menos uma pessoa"
                    :disabled="pessoas <= Math.max(2, partes.length + 1)" @click="mudarPessoas(-1)">−</button>
            <span class="titulo w-10 text-center text-3xl font-bold tabular-nums">{{ pessoas }}</span>
            <button type="button" class="btn-secundario h-12 w-12 shrink-0 p-0 text-2xl" aria-label="Mais uma pessoa"
                    :disabled="pessoas >= 30" @click="mudarPessoas(1)">+</button>
          </div>
          <div class="min-w-0 text-right">
            <p class="titulo whitespace-nowrap text-xl font-bold text-acao tabular-nums">{{ reais(valorDeCada) }}</p>
            <p class="text-xs text-ink-600">{{ partes.length ? 'cada um que falta' : 'cada um' }}</p>
          </div>
        </div>
      </div>

      <!-- quem já pagou -->
      <div v-if="partes.length" class="card px-4 py-2" data-parte="partes-pagas">
        <ul class="divide-y divide-linha">
          <li v-for="p in partes" :key="p.n" class="flex items-center justify-between gap-2 py-1.5 text-sm">
            <span class="min-w-0">
              <span class="font-semibold"><span class="text-ok">✓</span> Pessoa {{ p.n }}</span>
              <span class="text-ink-600"> · {{ nomeDaForma(p.forma) }}</span>
              <span v-if="p.trocoCents" class="text-ink-600"> · troco {{ reais(p.trocoCents) }}</span>
            </span>
            <b class="shrink-0 whitespace-nowrap tabular-nums">{{ reais(p.valorCents) }}</b>
          </li>
        </ul>
      </div>

      <p v-if="ultimoTroco" class="faixa-aviso text-center text-base" data-parte="troco-parte">
        Devolva de troco à pessoa {{ ultimoTroco.n }}: <b class="whitespace-nowrap">{{ reais(ultimoTroco.trocoCents) }}</b>
      </p>

      <!-- a pessoa da vez -->
      <div class="card space-y-3 px-4 py-3" data-parte="pessoa-da-vez">
        <div class="flex items-baseline justify-between gap-2">
          <p class="titulo text-lg font-bold">{{ tituloDaVez }}</p>
          <button v-if="etapa === 'forma' && (jeito === 'valor' || (jeito === 'itens' && itens.length))" type="button"
                  class="text-sm font-semibold text-acao underline" @click="voltar">alterar valor</button>
        </div>

        <!-- ETAPA VALOR: cada um paga um valor (teclado da tela) -->
        <template v-if="etapa === 'valor' && jeito === 'valor'">
          <div class="rounded-xl bg-acao-claro px-4 py-3 text-right" data-parte="valor-digitado">
            <p class="text-xs font-semibold text-ink-600">Quanto esta pessoa paga</p>
            <p class="titulo whitespace-nowrap text-[34px] font-bold leading-tight text-acao tabular-nums">{{ reais(valorCents) }}</p>
          </div>
          <div class="flex items-center justify-between gap-2">
            <p class="min-w-0 text-sm text-ink-700">
              <template v-if="avisoTeclado"><span class="text-alerta">{{ avisoTeclado }}</span></template>
              <template v-else-if="valorCents > 0 && valorCents < total">Depois faltam <b class="whitespace-nowrap">{{ reais(total - valorCents) }}</b></template>
              <template v-else>Digite: 2-5-0-0 = R$ 25,00</template>
            </p>
            <button type="button" data-acao="pagar-o-resto" class="btn-secundario min-h-[40px] shrink-0 px-3 text-sm" @click="valorCents = total; avisoTeclado = ''">Tudo</button>
          </div>
          <div class="grid grid-cols-3 gap-2" data-parte="teclado">
            <button v-for="t in ['1', '2', '3', '4', '5', '6', '7', '8', '9']" :key="t" type="button"
                    class="btn-secundario min-h-[50px] text-2xl font-bold" @click="tecla(t)">{{ t }}</button>
            <button type="button" class="btn-secundario min-h-[50px] text-sm font-semibold" @click="tecla('limpar')">Limpar</button>
            <button type="button" class="btn-secundario min-h-[50px] text-2xl font-bold" @click="tecla('0')">0</button>
            <button type="button" class="btn-secundario min-h-[50px] text-xl" aria-label="Apagar" @click="tecla('apagar')">⌫</button>
          </div>
        </template>

        <!-- ETAPA VALOR: cada um paga o que consumiu (computador) -->
        <template v-else-if="etapa === 'valor' && jeito === 'itens'">
          <p v-if="carregandoItens" class="py-2 text-sm text-ink-600">Carregando os itens…</p>
          <ul v-else class="max-h-[300px] space-y-2 overflow-y-auto">
            <li v-for="i in itensAbertos" :key="i.id">
              <button type="button" class="flex min-h-[48px] w-full items-center gap-2 rounded-lg border px-3 py-2 text-left"
                      :class="marcados.includes(i.id) ? 'border-acao bg-acao-claro' : 'border-linha'" @click="marcar(i.id)">
                <span class="w-5 shrink-0 text-center font-bold text-acao">{{ marcados.includes(i.id) ? '✓' : '○' }}</span>
                <span class="min-w-0 flex-1">
                  <span class="block font-semibold">{{ i.quantidade }}× {{ i.nome }}</span>
                  <span v-if="contas.length > 1" class="block text-xs text-ink-600">{{ i.conta }}</span>
                </span>
                <span class="titulo shrink-0 whitespace-nowrap font-semibold tabular-nums">{{ reais(i.subtotalCents) }}</span>
              </button>
            </li>
          </ul>
          <p class="flex justify-between text-sm"><span>Esta pessoa paga</span><b class="tabular-nums">{{ reais(valorCents) }}</b></p>
        </template>

        <!-- ETAPA FORMA -->
        <template v-else>
          <p v-if="dividindo" class="flex items-baseline justify-between gap-2 rounded-xl bg-acao-claro px-4 py-2">
            <span class="text-sm font-semibold text-ink-700">Valor</span>
            <span class="titulo whitespace-nowrap text-2xl font-bold text-acao tabular-nums">{{ reais(valorDaVez) }}</span>
          </p>
          <div class="grid grid-cols-2 gap-2" data-parte="formas">
            <button v-for="f in FORMAS" :key="f.id" type="button" :data-forma="f.id" class="min-h-[54px] text-base font-semibold"
                    :class="forma === f.id ? 'btn-primario' : 'btn-secundario'" @click="escolherForma(f.id)">{{ f.nome }}</button>
          </div>

          <!-- dinheiro (25/12/2026, dono): precisa de troco? → o que o cliente entregou → total, entregou, TROCO -->
          <div v-if="forma === 'dinheiro'" class="space-y-3 border-t border-linha pt-3" data-parte="dinheiro">
            <p class="text-center text-lg font-bold">Precisa de troco?</p>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" data-troco="nao" class="min-h-[54px] text-lg font-semibold" :aria-pressed="querTroco === false"
                      :class="querTroco === false ? 'btn-primario' : 'btn-secundario'" @click="responderTroco(false)">Não</button>
              <button type="button" data-troco="sim" class="min-h-[54px] text-lg font-semibold" :aria-pressed="querTroco === true"
                      :class="querTroco === true ? 'btn-primario' : 'btn-secundario'" @click="responderTroco(true)">Sim</button>
            </div>

            <template v-if="querTroco">
              <div class="space-y-1 rounded-xl px-4 py-3" :class="recebidoCurto ? 'bg-fundo-cinza' : 'bg-success-100'" data-parte="troco">
                <p class="flex items-baseline justify-between"><span>{{ dividindo ? 'Valor desta pessoa' : 'Total da conta' }}</span><b class="whitespace-nowrap tabular-nums">{{ reais(valorDaVez) }}</b></p>
                <p class="flex items-baseline justify-between"><span>Cliente entregou</span><b class="titulo whitespace-nowrap text-2xl text-acao tabular-nums" data-parte="entregou">{{ reais(recebidoCents) }}</b></p>
                <p class="flex items-baseline justify-between border-t border-ink-300 pt-2">
                  <template v-if="!recebidoCents"><span class="w-full text-center text-sm text-ink-600">Digite: 1-0-0-00 = R$ 100,00</span></template>
                  <template v-else-if="recebidoCurto"><span class="font-semibold text-erro">Falta</span><b class="whitespace-nowrap text-xl text-erro tabular-nums">{{ reais(valorDaVez - recebidoCents) }}</b></template>
                  <template v-else><span class="text-lg font-bold">TROCO</span>
                    <span class="titulo whitespace-nowrap text-3xl font-bold text-ok tabular-nums" data-parte="valor-do-troco">{{ reais(trocoCents) }}</span></template>
                </p>
              </div>
              <div class="grid grid-cols-3 gap-2" data-parte="teclado-troco">
                <button v-for="t in ['1', '2', '3', '4', '5', '6', '7', '8', '9']" :key="t" type="button"
                        class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl font-bold" @click="tecla(t)">{{ t }}</button>
                <button type="button" class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl font-bold" @click="tecla('00')">00</button>
                <button type="button" class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl font-bold" @click="tecla('0')">0</button>
                <button type="button" class="btn-secundario !h-[44px] !min-h-0 !py-0 text-xl" aria-label="Apagar" @click="tecla('apagar')">⌫</button>
              </div>
            </template>
          </div>
        </template>
      </div>

      <p v-if="erro" class="faixa-erro">{{ erro }}</p>

      <!-- botões -->
      <div ref="botoes" class="space-y-2">
        <button v-if="etapa === 'valor'" type="button" data-acao="continuar" class="btn-primario min-h-[56px] w-full text-lg"
                :disabled="valorCents <= 0" @click="continuarParaForma">Continuar</button>
        <button v-else type="button" :data-acao="dividindo ? 'registrar-parte' : 'confirmar-pagamento'"
                class="btn-primario flex min-h-[60px] w-full flex-col items-center justify-center gap-0.5 px-3 leading-tight"
                :disabled="enviando || !forma || recebidoCurto || (forma === 'dinheiro' && querTroco === null) || valorDaVez <= 0" @click="registrar()">
          <span class="block whitespace-nowrap text-lg font-bold">{{ textoDoBotao.acao }}</span>
          <span v-if="textoDoBotao.valor" class="block whitespace-nowrap text-sm font-semibold tabular-nums opacity-90">{{ textoDoBotao.valor }}</span>
        </button>
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[48px] w-full whitespace-normal leading-tight" @click="voltar">
          {{ partes.length && !(etapa === 'forma' && jeito === 'valor') ? 'Sair (o que já foi pago fica registrado)' : 'Voltar' }}
        </button>
      </div>
    </template>
  </div>
</template>
