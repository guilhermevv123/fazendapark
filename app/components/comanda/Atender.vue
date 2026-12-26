<script setup lang="ts">
/**
 * O tablet do atendente (055). Dois jeitos de começar, os dois terminam no MESMO "confirmar":
 *
 * 1. **Pedido primeiro**: "Novo pedido" → escolhe os itens → encosta a pulseira → pronto: o
 *    pedido entra na conta daquela pulseira (toda pulseira já tem conta, aberta na entrada).
 *    Só para numa tela de conferir quando há aviso (menor de 18 com bebida, limite, conta alta).
 * 2. **Pulseira primeiro**: encosta a pulseira na tela inicial → aparece o menu dela:
 *    Adicionar pedido · Ver conta · Fechar conta · Voltar.
 *
 * Sem internet: a pulseira é reconhecida pela cópia guardada no tablet e o pedido vai pra
 * fila (`comandaOffline.ts`) — sobe sozinho quando a rede volta, uma vez só.
 * Depois de confirmar, o atendente tem alguns minutos pra desfazer (o prazo vem do gerente).
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { subirAoMudar } from '~/composables/topo'
import {
  chamar, conferirLocalAutomatico, contaDaPulseiraGuardada, desfazerDaFila, ehFaltaDeRede, enfileirar, falhouARede, estado, faixaLarga, marcarLocalAutomatico, mensagemDoErro, semRedeNenhuma, noAppDoTablet, novoIdLocal, online, sincronizar,
  type ContaGuardada,
} from '~/composables/comandaOffline'
import { dataHora, reais, semAcento } from '~/composables/formato'
import { iconeDaCategoria, iconeDoItem } from '~/composables/comandaIcones'
import ComandaIcone from '~/components/comanda/Icone.vue'
import FotoDoItem from '~/components/comanda/FotoDoItem.vue'
import ComandaAbrirConta from '~/components/comanda/AbrirConta.vue'
import ComandaConta from '~/components/comanda/Conta.vue'
import ComandaPagamento from '~/components/comanda/Pagamento.vue'
import ComandaPixQr from '~/components/comanda/PixQr.vue'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'


/**
 * `modo` (15/12/2026, maquininha de uma função): 'abrir' só abre conta (encostou pulseira sem
 * conta → vai direto pra abertura); 'pedido' só lança pedido (sem abrir conta e sem receber).
 * 'tudo' é o de sempre (atendente, caixa, gerente e o site).
 */
const props = withDefaults(defineProps<{ modo?: 'tudo' | 'abrir' | 'pedido' | 'balanca' }>(), { modo: 'tudo' })
const soAbre = computed(() => props.modo === 'abrir')
/** 'balanca' (19/12/2026, dono): opção própria do Menu. Escolhe o produto ao quilo → peso → pulseira. */
const soBalanca = computed(() => props.modo === 'balanca')
const soPedido = computed(() => props.modo === 'pedido')
/**
 * 19/12/2026 (dono): no app da maquininha, "Lançar pedido" abre DIRETO no cardápio. O local de venda
 * já é escolhido no Menu (cartão de cima), então aqui ele não aparece de novo. Só cai na escolha
 * do local se nenhum estiver escolhido e houver mais de um cadastrado.
 */
const direto = computed(() => noAppDoTablet.value && !soAbre.value)

type Tela = 'inicio' | 'menu' | 'cardapio' | 'ler' | 'confirmar' | 'feito' | 'cancelado' | 'conta' | 'abrir' | 'fechar' | 'pago' | 'semCartao' | 'vendido'
const tela = ref<Tela>('inicio')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
watch(tela, (t) => {
  faixaLarga.value = t === 'cardapio'
  // o aviso "abra a conta (botão abaixo)" ficava velho em cima da tela de abrir conta (14/12/2026)
  if (t === 'abrir') erro.value = ''
}, { immediate: true })
onBeforeUnmount(() => { faixaLarga.value = false })
const erro = ref('')
const carregando = ref(false)

/* ------------------------------------------------------------------ a pulseira lida */

interface Leitura {
  uid: string
  tipo: string // em_uso | livre | nao_cadastrada | bloqueada | descartada
  conta: (ContaGuardada & { faltaCents?: number; pagoCents?: number; abertaEm?: string; responsavelTelefone?: string | null }) | null
  grupo: any[]
  podeFechar: boolean
  daCopia: boolean // sem internet: veio da cópia guardada
  motivo?: string | null
  nova?: boolean // cadastrada agora, na primeira leitura
  rapida?: boolean // pedido lançado direto pela cópia do tablet, sem consultar a pulseira antes
}
const lida = ref<Leitura | null>(null)

async function lerPulseira(uid: string): Promise<Leitura> {
  try {
    // 2,5 s no máximo (era 5 s até 20/12): rede ruim cai na cópia guardada em vez de deixar o
    // atendente esperando com a pulseira na mão. Resposta normal do sistema: 0,2 a 0,5 s.
    const r = await chamar<any>(`/api/comandas/pulseira/${encodeURIComponent(uid)}`, { timeout: 2500 })
    return { uid, tipo: r.tipo, conta: r.conta ?? null, grupo: r.grupo ?? [], podeFechar: !!r.podeFechar, daCopia: false, motivo: r.motivo, nova: !!r.nova }
  } catch (e) {
    if (!ehFaltaDeRede(e)) throw e
    falhouARede()
    const c = contaDaPulseiraGuardada(uid)
    return { uid, tipo: c ? 'em_uso' : 'desconhecida', conta: c, grupo: [], podeFechar: false, daCopia: true }
  }
}

const SITUACAO_RUIM: Record<string, string> = {
  bloqueada: 'Esta pulseira está BLOQUEADA (foi dada como perdida). Recolha e chame o caixa.',
  descartada: 'Esta pulseira foi descartada. Recolha e entregue outra pulseira.',
  desconhecida: 'Sem internet e esta pulseira não tem conta na cópia do tablet. Abrir conta precisa de internet.',
}
/** 20/12/2026: a mesma frase em toda tela que lê cartão sem dono */
const CARTAO_SEM_DONO = 'Este cartão ainda não está registrado em nenhuma pessoa. Nada foi lançado. Registre primeiro: Abrir conta → Entregar cartão.'

async function aoLer(uid: string) {
  // Balança no peso (auditoria 24/12/2026): cartão encostado ANTES de digitar o peso ficava guardado
  // escondido atrás do teclado e o prato ia pra esse cartão depois, sem novo toque (podia ser de outra pessoa)
  if (soBalanca.value && pesando.value) { bip('erro'); erro.value = 'Digite o peso primeiro. Depois encoste o cartão.'; return }
  // no cardápio com itens escolhidos, encostar a pulseira já vale como "Continuar"
  const comPedido = tela.value === 'ler' || (tela.value === 'cardapio' && carrinho.value.length > 0)
  /*
   * Em Abrir conta e Ver conta (sem pedido no meio), encostar OUTRA pulseira troca pra ela. Antes
   * a leitura era ignorada calada: um cartão de banco encostado por engano prendia a tela em
   * "Abrir conta" e a pulseira certa "não ia" (15/12/2026). A mesma pulseira de novo não faz nada.
   */
  const trocaDePulseira = (tela.value === 'abrir' && !carrinho.value.length) || tela.value === 'conta'
  if (trocaDePulseira && lida.value?.uid === uid) { bip('ok'); return } // a mesma: só confirma que leu
  // direto no cardápio (app da maquininha), sem item escolhido: encostar a pulseira mostra a conta dela
  const cardapioVazio = direto.value && tela.value === 'cardapio' && !carrinho.value.length
  if (!comPedido && !trocaDePulseira && !cardapioVazio && !['inicio', 'menu', 'feito', 'cancelado', 'pago', 'vendido'].includes(tela.value)) {
    // fechando a conta, confirmando ou escolhendo itens: não troca no meio, mas avisa
    if (lida.value?.uid !== uid) {
      bip('erro')
      erro.value = tela.value === 'cardapio'
        ? 'Escolha os itens primeiro. Depois encoste a pulseira.'
        : 'Termine esta tela ou volte antes de ler outra pulseira.'
    }
    return
  }
  if (enviando.value || carregando.value) {
    // 20/12/2026 (dono: "encosto e não acontece nada"): outra pulseira encostada enquanto a
    // anterior ainda está indo pro servidor era jogada fora. Agora espera e é lida em seguida.
    // A MESMA pulseira de novo é só o atendente encostando duas vezes: a primeira já está indo.
    if (lida.value?.uid !== uid) pulseiraNaFila = { uid, em: Date.now() }
    return
  }
  erro.value = ''
  carregando.value = true
  try {
    if (comPedido) {
      tela.value = 'ler' // "Lançando…" aparece na hora, enquanto o servidor responde
      // Rápido: a pulseira está na cópia das contas abertas que o tablet atualiza a cada 6 s →
      // lança direto, sem a consulta antes (era uma ida e volta a mais ao servidor). O servidor
      // acha a conta pela pulseira e confere tudo de novo (fechada, limite, menor).
      const c = online.value ? contaDaPulseiraGuardada(uid) : null
      if (c) {
        lida.value = { uid, tipo: 'em_uso', conta: c, grupo: [], podeFechar: false, daCopia: false, rapida: true }
        carregando.value = false
        await lancarNaConta()
        return
      }
      carregando.value = false
      await lerELancar(uid)
      return
    }
    const l = await lerPulseira(uid)
    lida.value = l
    bip(l.tipo === 'em_uso' || ['livre', 'nao_cadastrada'].includes(l.tipo) ? 'ok' : 'erro')
    tela.value = soAbre.value && ['livre', 'nao_cadastrada'].includes(l.tipo) && online.value ? 'abrir' : 'menu'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally { carregando.value = false }
}
useLeitorDePulseira(aoLer)
let pulseiraNaFila: { uid: string; em: number } | null = null

/** pedido primeiro, pelo caminho completo: consulta a pulseira e, se tiver conta, lança nela */
async function lerELancar(uid: string) {
  carregando.value = true
  let l: Leitura
  try { l = await lerPulseira(uid) } catch (e) {
    bip('erro'); erro.value = mensagemDoErro(e); return
  } finally { carregando.value = false }
  lida.value = l
  // pulseira sem conta (ou sem internet e fora da cópia): o pedido vai mesmo assim e o servidor
  // abre a conta dela na hora (15/12/2026: toda pulseira já vale como comanda)
  // o Balcão continua sem abrir conta de pulseira livre (a conta nasce na entrada); sem internet
  // e fora da cópia ("desconhecida") não dá pra saber, então o pedido vai e o servidor resolve
  // 19/12/2026 (dono): só lança em cartão LIGADO A UMA PESSOA (entregue em Abrir conta). Cartão
  // livre é recusado em todas as funções; quando a conta é paga, o cartão volta a ficar livre.
  const livre = ['livre', 'nao_cadastrada'].includes(l.tipo)
  // 20/12/2026 (dono: "cartão que não está registrado em nenhuma pessoa não pode comprar, de jeito
  // nenhum"): sem internet, cartão fora da cópia das contas abertas também é recusado. Antes o pedido
  // ia e o servidor abria uma conta sem dono. A cópia se atualiza a cada 6 s com internet.
  if (l.conta && l.tipo === 'em_uso') { await lancarNaConta(); return }
  bip('erro')
  tela.value = 'ler'
  erro.value = livre ? CARTAO_SEM_DONO
    : l.tipo === 'desconhecida' ? 'Sem internet, e este cartão não está na lista de contas desta maquininha. Nada foi lançado. Se o cartão acabou de ser entregue, espere a internet voltar.'
    : (SITUACAO_RUIM[l.tipo] ?? 'Esta pulseira não pode receber pedido.')
}


/* ------------------------------------------------------------------ o carrinho */

const categoria = ref<string>('')
/** linha do pedido. Item ao peso (063): uma linha por prato, com o peso e o valor já calculado; `chave` separa os pratos */
const carrinho = ref<{ chave: string; itemId: string; nome: string; precoCents: number; quantidade: number; maior18: boolean; pesoGramas?: number | null; pesoBrutoGramas?: number | null }[]>([])
const mesa = ref('')
const clienteNome = ref('')
/** "12" vira "Mesa 12"; "Quiosque 3" fica como está */
const mesaTexto = computed(() => /^\d+$/.test(mesa.value.trim()) ? `Mesa ${mesa.value.trim()}` : mesa.value.trim())
const observacao = ref('')
/** a barra de baixo do celular só mostra o campo de observação quando tocam em "+ Observação" */
const vendoObservacao = ref(false)
const pontoId = ref<string>('')
onMounted(() => {
  try { pontoId.value = localStorage.getItem('dt_comanda_ponto') ?? '' } catch { /* sem storage */ }
})
watch(pontoId, (v) => { try { localStorage.setItem('dt_comanda_ponto', v) } catch { /* sem storage */ } })

// com o local já escolhido, a lista fica fechada (uma linha só); 'Trocar' abre
const trocandoLocal = ref(false)
const pontoAtual = computed(() => estado.value?.pontos.find((p) => p.id === pontoId.value) ?? null)
/** o dono prendeu esta pessoa a local(is) (056): a lista já vem só com eles; com um só, ele vem marcado */
const pontoFixo = computed(() => !!estado.value?.eu.pontoFixo)
watch(() => [pontoFixo.value, pontoId.value, estado.value?.pontos.map((p) => p.id).join(',')] as const, () => {
  const lista = estado.value?.pontos ?? []
  if (!pontoFixo.value || !lista.length) return
  if (!lista.some((p) => p.id === pontoId.value)) pontoId.value = lista[0]!.id
}, { immediate: true })
// direto (app da maquininha): com o local já escolhido no Menu (ou um só cadastrado), abre no cardápio
watch(() => [pontoAtual.value?.id, estado.value?.pontos.length] as const, () => {
  if (!direto.value) return
  const lista = estado.value?.pontos ?? []
  if (conferirLocalAutomatico(lista.length)) { pontoId.value = ''; return }
  if (!pontoAtual.value && lista.length === 1) { pontoId.value = lista[0]!.id; marcarLocalAutomatico(lista[0]!.id); return }
  if (pontoAtual.value && tela.value === 'inicio' && !lida.value) tela.value = 'cardapio'
}, { immediate: true })

// Divide os locais em linhas do mesmo tamanho (5 = 3+2, 4 = 2+2, 7 = 4+3), sem buraco no fim.
function porLinha(n: number, max: number): number[] {
  if (!n) return []
  const linhas = Math.ceil(n / max)
  const base = Math.floor(n / linhas)
  const sobra = n % linhas
  const tamanhos: number[] = []
  for (let l = 0; l < linhas; l++) {
    const k = base + (l < sobra ? 1 : 0)
    for (let i = 0; i < k; i++) tamanhos.push(k)
  }
  return tamanhos
}
const larguraDoLocal = computed(() => {
  const n = estado.value?.pontos.length ?? 0
  const celular = porLinha(n, 2)
  const grande = porLinha(n, n <= 8 ? 4 : 5)
  const largura = (k: number) => `calc((100% - ${(k - 1) * 0.5}rem) / ${k})`
  return celular.map((k, i) => ({ '--l': largura(k), '--l-sm': largura(grande[i]) }))
})
/**
 * As categorias do Novo pedido ("Tudo" + as do local), em linhas iguais do tablet pra cima.
 * Quantas cabem por linha sai da largura de verdade da faixa (cada botão precisa de ~150px),
 * medida ao vivo: o mesmo cardápio fica certo no tablet em pé, deitado e no computador.
 */
const faixaCategorias = ref<HTMLElement | null>(null)
const larguraDaFaixa = ref(0)
let medidor: ResizeObserver | null = null
watch(faixaCategorias, (el) => {
  medidor?.disconnect()
  if (!el) return
  // no próximo quadro e só se a largura mudou: senão o próprio rearranjo dispara outra medida (laço)
  medidor = new ResizeObserver(([e]) => {
    const w = Math.round(e?.contentRect.width ?? 0)
    if (w !== larguraDaFaixa.value) requestAnimationFrame(() => { larguraDaFaixa.value = w })
  })
  medidor.observe(el)
})
onBeforeUnmount(() => medidor?.disconnect())
const larguraDaCategoria = computed(() => {
  const n = (categoriasDoLocal.value?.length ?? 0) + 1
  const cabem = Math.max(1, Math.floor((larguraDaFaixa.value + 8) / (150 + 8)))
  const largura = (k: number) => `calc((100% - ${(k - 1) * 0.5}rem) / ${k})`
  return porLinha(n, cabem).map((k) => ({ '--l-sm': largura(k) }))
})
/** o que ESTE local vende (o gerente escolhe em Gestão → Configurações → Locais de venda); sem local, tudo */
const categoriasDoLocal = computed(() => {
  const todas = estado.value?.categorias ?? []
  const so = pontoAtual.value?.categorias
  // categoria sem nenhum produto à venda aqui não vira botão: um "Cervejas" vazio só confunde (20/12/2026)
  const comProduto = new Set((estado.value?.itens ?? [])
    .filter((i) => !(noAppDoTablet.value && i.porPeso)).map((i) => i.categoriaId))
  return (so ? todas.filter((c) => so.includes(c.id)) : todas).filter((c) => comProduto.has(c.id))
})
/** tela de 640 px ou mais (o `sm:` do Tailwind): só o tamanho do ícone reserva muda */
const telaLarga = ref(false)
let mqLarga: MediaQueryList | null = null
const mudouLargura = (e: { matches: boolean }) => { telaLarga.value = e.matches }
onMounted(() => {
  mqLarga = window.matchMedia('(min-width: 640px)')
  telaLarga.value = mqLarga.matches
  mqLarga.addListener(mudouLargura) // addListener: o WebView do Android 7 não tem addEventListener aqui
})
onBeforeUnmount(() => mqLarga?.removeListener(mudouLargura))
const buscaItem = ref('')
/** cada palavra buscada sem o "s" do plural: "cervejas" acha "Cerveja long neck" (20/12/2026) */
const palavrasDaBusca = computed(() => semAcento(buscaItem.value).split(/\s+/).filter(Boolean)
  .map((p) => (p.length > 3 && p.endsWith('s') ? p.slice(0, -1) : p)))
/** a busca olha o nome do produto E o da categoria dele (a pessoa digita "cerveja", "doce", "drink") */
function casaComBusca(i: { nome: string; categoriaId: string }) {
  const onde = `${semAcento(i.nome)} ${semAcento(catDoItem(i.categoriaId)?.nome ?? '')}`
  return palavrasDaBusca.value.every((p) => onde.includes(p))
}
const itensVisiveis = computed(() => {
  const ids = new Set(categoriasDoLocal.value.map((c) => c.id))
  const b = palavrasDaBusca.value.length > 0
  return (estado.value?.itens ?? []).filter((i) => ids.has(i.categoriaId)
    // no app da maquininha o que é vendido ao quilo fica na opção Balança do Menu, não aqui (19/12/2026)
    && !(noAppDoTablet.value && i.porPeso)
    && (b ? casaComBusca(i) : !categoria.value || i.categoriaId === categoria.value))
})
/** o que é vendido ao quilo (a lista da Balança): todos, sem depender do local escolhido */
/** valor alto (R$ 10 mil+, R$ 1 milhão+) usa letra menor para caber na largura da maquininha (360 px) */
function letraDoValor(cents: number, normal: string, dezMil: string, milhao: string) {
  const v = Math.abs(cents)
  return v >= 100000000 ? milhao : v >= 1000000 ? dezMil : normal
}
/** preço no cartão do produto (3 por linha na maquininha): valor alto diminui a letra em vez de quebrar o número */
function tamanhoDoPreco(cents: number) {
  return cents >= 10000000 ? 'text-[10px]' : cents >= 100000 ? 'text-xs' : 'text-sm'
}
/*
 * Balança SÓ com os produtos DO PONTO DE VENDA (24/12/2026, dono: "se for pesar outro produto, deve
 * ser outro produto daquele ponto de venda"): a Sorveteria pesa sorvete, o Restaurante pesa comida,
 * Sobremesas/Petiscos pesa petisco. O cadastro não liga produto a local (as categorias não separam),
 * então a ligação é pelo nome: o local e o produto têm de cair no mesmo grupo de palavras. Local que
 * não cai em grupo nenhum (Recepção, Bar…) continua vendo todos.
 */
const GRUPOS_DA_BALANCA: string[][] = [
  ['sorvet', 'gelat', 'acai'],
  ['petisc', 'sobremes', 'doce'],
  ['restaurante', 'almoc', 'comida', 'quilo', 'self', 'refeic', 'prato'],
]
const semAcentoBalanca = (s: string) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
const gruposDe = (nome: string) => { const n = semAcentoBalanca(nome); return GRUPOS_DA_BALANCA.map((g, k) => (g.some((p) => n.includes(p)) ? k : -1)).filter((k) => k >= 0) }
const todosPorPeso = computed(() => (estado.value?.itens ?? []).filter((i) => i.porPeso))
const itensPorPeso = computed(() => {
  const doLocal = gruposDe(pontoAtual.value?.nome ?? '')
  if (!doLocal.length) return todosPorPeso.value
  const deste = todosPorPeso.value.filter((i) => gruposDe(i.nome).some((k) => doLocal.includes(k)))
  return deste.length ? deste : todosPorPeso.value
})
/** os produtos separados por categoria, na ordem do cardápio (em "Tudo" cada uma ganha um título) */
const gruposVisiveis = computed(() => categoriasDoLocal.value
  .map((c) => ({ ...c, icone: iconeDaCategoria(c), itens: itensVisiveis.value.filter((i) => i.categoriaId === c.id) }))
  .filter((g) => g.itens.length))
const catDoItem = (id: string) => estado.value?.categorias.find((c) => c.id === id)
const iconeDe = (i: { nome: string; icone?: string | null; categoriaId: string }) => iconeDoItem(i, catDoItem(i.categoriaId))
const qtdNoCarrinho = (id: string) => carrinho.value.find((c) => c.itemId === id)?.quantidade ?? 0
watch(pontoId, () => { categoria.value = '' })

/*
  arrastar o dedo para o lado em cima dos produtos troca a categoria (20/12/2026, dono: "se ela mover
  pro lado, vai trocando as categorias"). Para a esquerda vai para a próxima, para a direita volta.
  Só conta movimento claramente de lado (não atrapalha rolar a lista) e não anda além da primeira/última.
*/
let toqueIni: { x: number; y: number; t: number } | null = null
function comecouToque(e: TouchEvent) {
  const t = e.touches[0]
  toqueIni = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY, t: Date.now() } : null
}
function terminouToque(e: TouchEvent) {
  const ini = toqueIni
  toqueIni = null
  const t = e.changedTouches[0]
  if (!ini || !t || buscaItem.value.trim()) return
  const dx = t.clientX - ini.x
  const dy = t.clientY - ini.y
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || Date.now() - ini.t > 800) return
  const ordem = ['', ...categoriasDoLocal.value.map((c) => c.id)]
  const aqui = Math.max(0, ordem.indexOf(categoria.value))
  const prox = Math.min(ordem.length - 1, Math.max(0, aqui + (dx < 0 ? 1 : -1)))
  if (prox === aqui) return
  categoria.value = ordem[prox] ?? ''
  // a fila de categorias acompanha: o botão escolhido vem para o meio da faixa
  nextTick(() => {
    const faixa = faixaCategorias.value
    const botao = faixa?.children[prox] as HTMLElement | undefined
    if (!faixa || !botao) return
    const f = faixa.getBoundingClientRect()
    const b = botao.getBoundingClientRect()
    faixa.scrollLeft += (b.left + b.width / 2) - (f.left + f.width / 2)
  })
}

/* locais de venda: o gerente cria, renomeia e exclui num painel, sem sair do tablet */
const gerindoLocais = ref(false)
const novoLocal = ref('')
const renomeando = ref<{ id: string; nome: string } | null>(null)
const excluindo = ref<{ id: string; nome: string } | null>(null)
const erroLocal = ref('')
const salvandoLocal = ref(false)
function abrirLocais() { gerindoLocais.value = true; novoLocal.value = ''; renomeando.value = null; excluindo.value = null; erroLocal.value = '' }
async function salvarLocal(corpo: Record<string, unknown>, depois: (r: any) => void) {
  erroLocal.value = ''
  salvandoLocal.value = true
  try {
    const r = await chamar<any>('/api/comandas/cardapio', { method: 'POST', body: { tipo: 'ponto', ...corpo } })
    await sincronizar()
    depois(r)
  } catch (e) { erroLocal.value = mensagemDoErro(e) } finally { salvandoLocal.value = false }
}
const criarLocal = () => salvarLocal({ nome: novoLocal.value.trim() }, (r) => { pontoId.value = r.id; novoLocal.value = '' })
const renomearLocal = () => renomeando.value && salvarLocal({ id: renomeando.value.id, nome: renomeando.value.nome.trim() }, () => { renomeando.value = null })
const excluirLocal = () => excluindo.value && salvarLocal({ id: excluindo.value.id, excluir: true }, () => {
  if (pontoId.value === excluindo.value?.id) pontoId.value = ''
  excluindo.value = null
})
const totalCarrinho = computed(() => carrinho.value.reduce((s, i) => s + i.precoCents * i.quantidade, 0))
const qtdCarrinho = computed(() => carrinho.value.reduce((s, i) => s + i.quantidade, 0))

function por(item: { id: string; nome: string; precoCents: number; maior18: boolean; esgotado: boolean; porPeso?: boolean }) {
  if (item.porPeso) { abrirPeso(item); return }
  const l = carrinho.value.find((c) => c.itemId === item.id && !c.pesoGramas)
  if (l) l.quantidade++
  else carrinho.value.push({ chave: item.id, itemId: item.id, nome: item.nome, precoCents: item.precoCents, quantidade: 1, maior18: item.maior18 })
}
/** tira um do produto (o último prato, se for ao peso) */
function tirar(itemId: string) {
  const l = [...carrinho.value].reverse().find((c) => c.itemId === itemId)
  if (l) tirarLinha(l.chave)
}
function tirarLinha(chave: string) {
  const l = carrinho.value.find((c) => c.chave === chave)
  if (!l) return
  l.quantidade--
  if (l.quantidade <= 0 || l.pesoGramas) carrinho.value = carrinho.value.filter((c) => c.chave !== chave)
}

/* ---- refeição ao peso (17/12/2026): o atendente digita o peso da balança e o valor sai na hora.
   Os números entram como na balança: 4-5-2 = 0,452 kg. O servidor refaz a conta com o preço dele. */
/** ícone de balança de cozinha: prato em cima, base com visor (21/12/2026, dono: o antigo não parecia balança) */
const ICONE_BALANCA = 'M4 6h16M5 6c0 2 3 3.5 7 3.5S19 8 19 6M12 9.5V12M4.5 12h15l1 9h-17zM9.5 16.5h5'
const pesando = ref<{ id: string; nome: string; precoCents: number; maior18: boolean; taraGramas?: number; categoriaId?: string; foto?: string | null; icone?: string | null } | null>(null)
const pesoDigitado = ref('')
/** o que a balança mostra (com o prato) */
const pesoBruto = computed(() => Number(pesoDigitado.value || '0'))
/** tara (064): peso do prato/pote cadastrado no painel, descontado aqui */
const taraDoPeso = computed(() => Math.max(0, Number(pesando.value?.taraGramas ?? 0)))
/** peso cobrado = balança − prato. É ele que vai pro servidor (que recalcula o valor com o preço dele). */
const pesoGramas = computed(() => Math.max(0, pesoBruto.value - taraDoPeso.value))
const pesoMenorQueOPrato = computed(() => pesoBruto.value > 0 && taraDoPeso.value > 0 && pesoBruto.value <= taraDoPeso.value)
const pesoEmKg = (g: number) => `${(g / 1000).toFixed(3).replace('.', ',')} kg`
const kgSoNumero = (g: number) => (g / 1000).toFixed(3).replace('.', ',')
const valorDoPeso = computed(() => pesando.value ? Math.round((pesando.value.precoCents * pesoGramas.value) / 1000) : 0)
/*
 * CADA BALANÇA É UM PONTO DE VENDA (24/12/2026, dono: "não pode voltar pra tela inicial, tem que
 * manter lá mesmo, pra agilizar"): a maquininha da sorveteria pesa sorvete o dia todo. Depois da
 * venda ela volta direto pro peso do MESMO produto (o último pesado nesta maquininha), pronta pro
 * próximo cliente. O Voltar do peso leva à lista, pra trocar de produto quando precisar.
 */
const CHAVE_PRODUTO_DA_BALANCA = 'cp_balanca_produto'
function lembrarProdutoDaBalanca(id: string) { try { localStorage.setItem(CHAVE_PRODUTO_DA_BALANCA, id) } catch { /* sem storage */ } }
function proximoDaBalanca() {
  novoPedido()
  if (!soBalanca.value || tela.value !== 'cardapio') return
  let id = ''
  try { id = localStorage.getItem(CHAVE_PRODUTO_DA_BALANCA) ?? '' } catch { /* sem storage */ }
  const it = itensPorPeso.value.find((i) => i.id === id && !i.esgotado)
  if (it) abrirPeso(it)
}
function abrirPeso(item: { id: string; nome: string; precoCents: number; maior18: boolean; esgotado?: boolean; taraGramas?: number }) {
  if (soBalanca.value && semLocal()) return
  if (soBalanca.value) lembrarProdutoDaBalanca(item.id)
  pesando.value = item
  pesoDigitado.value = ''
}
function teclaPeso(t: string) {
  if (t === 'apagar') pesoDigitado.value = pesoDigitado.value.slice(0, -1)
  else if (t === 'limpar') pesoDigitado.value = ''
  else if (pesoDigitado.value.length < 5) {
    const novo = (pesoDigitado.value + t).replace(/^0+/, '')
    // o servidor aceita até 50 kg: acima disso nem deixa digitar (antes o pedido era recusado depois)
    if (Number(novo) <= 50000) pesoDigitado.value = novo
  }
}
function confirmarPeso() {
  const it = pesando.value
  const g = pesoGramas.value
  if (!it || g <= 0) return
  carrinho.value.push({ chave: `${it.id}#${Date.now()}`, itemId: it.id, nome: `${it.nome} (${pesoEmKg(g)})`,
    precoCents: valorDoPeso.value, quantidade: 1, maior18: it.maior18, pesoGramas: g, pesoBrutoGramas: pesoBruto.value })
  pesando.value = null
  // Balança: um prato por vez → antes da pulseira, pergunta se vai bebida (20/12/2026)
  if (soBalanca.value) perguntaBebida.value = true
}
/*
 * Balança + bebida (20/12/2026, dono: "antes disso apareça uma opção… se a pessoa quiser beber algo").
 * Pesou o prato → "Vai querer algo para beber?". Sim: abre o cardápio inteiro com o prato já no pedido,
 * escolhe a bebida e Continuar → uma pulseira só para os dois. Não: vai direto para a pulseira.
 */
const perguntaBebida = ref(false)
const comBebida = ref(false)
/*
 * Vários pratos num cartão só (20/12/2026, dono: "esse cartão vai atender 3 pessoas… vai poder colocar de
 * vários… e depois vai dar a soma total"). Cada prato pesado entra como uma linha; a janela mostra todos
 * e a soma, com "+ Pesar outro prato" antes de decidir se vai mais alguma coisa.
 */
const pratosDaBalanca = computed(() => carrinho.value.filter((c) => c.pesoGramas))
const totalDosPratos = computed(() => pratosDaBalanca.value.reduce((s, c) => s + c.precoCents * c.quantidade, 0))
/** + Pesar outro prato: com um produto ao quilo só, abre o peso direto; com mais de um, volta à lista (os pratos ficam) */
function pesarOutroPrato() {
  perguntaBebida.value = false
  // 24/12/2026 (dono: "clicar em pesar outro já deve aparecer pra digitar"): abre o peso direto,
  // no produto do último prato (é o do ponto de venda). "Trocar" no peso leva à lista, se precisar.
  const ultimo = [...pratosDaBalanca.value].reverse()[0]
  const it = itensPorPeso.value.length === 1 ? itensPorPeso.value[0]
    : itensPorPeso.value.find((i) => i.id === ultimo?.itemId && !i.esgotado)
  if (it) abrirPeso(it)
}
/** no peso, escolher outro produto da lista (só quando o ponto tem mais de um); os pratos ficam */
function trocarProdutoDoPeso() {
  pesando.value = null
  perguntaBebida.value = false
}
/** tira um prato pesado errado; sem nenhum, a janela fecha e volta à lista */
function tirarPrato(chave: string) {
  carrinho.value = carrinho.value.filter((c) => c.chave !== chave)
  if (!pratosDaBalanca.value.length) perguntaBebida.value = false
}
/** fechar o teclado do peso: na Balança com pratos já pesados, volta à janela deles */
/* um produto só neste ponto de venda: a Balança já abre no peso dele (sem lista pra escolher) */
const umSoProduto = computed(() => soBalanca.value && itensPorPeso.value.length === 1)
watch(() => [tela.value, umSoProduto.value, !!pesando.value, perguntaBebida.value, comBebida.value, pratosDaBalanca.value.length] as const,
  ([t, um, pesa, pergunta, bebida, pratos]) => {
    if (t === 'cardapio' && um && !pesa && !pergunta && !bebida && !pratos) abrirPeso(itensPorPeso.value[0]!)
  }, { immediate: true, flush: 'post' })
/**
 * "‹ Voltar" do peso (auditoria 24/12/2026): com um produto só, o peso É a Balança — fechar só o
 * reabria na hora e o atendente ficava preso. Aí ele faz o mesmo que o Voltar do topo (vai ao Menu).
 */
function voltarDoPeso() {
  if (umSoProduto.value && !pratosDaBalanca.value.length && noAppDoTablet.value) {
    window.dispatchEvent(new Event('voltarAndroid'))
    return
  }
  fecharPeso()
}
function fecharPeso() {
  pesando.value = null
  if (soBalanca.value && pratosDaBalanca.value.length && !comBebida.value) perguntaBebida.value = true
}
/** "Voltar" da tela da pulseira: na Balança volta à janela dos pratos (ou ao cardápio dos itens), sem perder nada */
function voltarDaLeitura() {
  if (soBalanca.value && !comBebida.value && pratosDaBalanca.value.length) perguntaBebida.value = true
  tela.value = 'cardapio'
}
function soOPrato() {
  perguntaBebida.value = false
  continuar()
}
function querBebida() {
  perguntaBebida.value = false
  comBebida.value = true
  categoria.value = ''
  buscaItem.value = ''
}
/** do cardápio da bebida volta à pergunta, só com o prato */
function voltarDaBebida() {
  carrinho.value = carrinho.value.filter((c) => c.pesoGramas)
  comBebida.value = false
  buscaItem.value = ''
  perguntaBebida.value = true
}
/*
 * Balança: voltar pra lista sempre começa um prato novo (carrinho vazio). Depois de lançar, volta
 * sozinha pra lista em alguns segundos, pra fila andar (pausa se o atendente for cancelar).
 */
watch(tela, (t) => { if (soBalanca.value && t === 'cardapio' && !comBebida.value && !perguntaBebida.value) { carrinho.value = []; lida.value = null; erro.value = '' } })
function limparPedido() {
  carrinho.value = []
  mesa.value = ''
  clienteNome.value = ''
  observacao.value = ''
  vendoObservacao.value = false
  buscaItem.value = ''
  perguntaBebida.value = false
  comBebida.value = false
}

const semLocal = () => {
  if (pontoAtual.value) return false
  erro.value = 'Escolha primeiro, lá em cima, o local de venda deste tablet.'
  bip('erro')
  return true
}
function novoPedido() {
  if (semLocal()) { tela.value = 'inicio'; return }
  limparPedido()
  lida.value = null
  tela.value = 'cardapio'
}
function adicionarNaConta() {
  if (semLocal()) { tela.value = 'inicio'; return }
  limparPedido()
  tela.value = 'cardapio'
}
/** Itens escolhidos → encosta a pulseira (ou, se a pulseira já foi lida antes, lança nela). */
function continuar() {
  if (!carrinho.value.length) return
  erro.value = ''
  if (lida.value?.conta && lida.value.tipo === 'em_uso') { lancarNaConta(); return }
  tela.value = 'ler'
}
/**
 * Pulseira com conta: o pedido entra direto. Só para na tela de conferir quando há aviso
 * (menor de 18 com bebida, passa do limite, conta alta) ou quando o lançamento falhou.
 */
async function lancarNaConta() {
  pin.value = ''
  precisaPin.value = ''
  if (avisosConfirmar.value.length) { tela.value = 'confirmar'; return }
  await confirmar()
  if (tela.value !== 'feito') tela.value = 'confirmar'
}
function voltarInicio() {
  lida.value = null
  limparPedido()
  erro.value = ''
  tela.value = direto.value && pontoAtual.value ? 'cardapio' : 'inicio'
}

/*
 * Botão de voltar do Android no app da maquininha (15/12/2026): volta um passo DENTRO desta tela
 * (o mesmo que os botões "Voltar" daqui fazem). Na tela inicial não trata: o app vai pro menu.
 * Durante o envio do pedido não faz nada, pra não sair com o lançamento no meio.
 */
function voltarUmPasso(e: Event) {
  if (enviando.value) { e.preventDefault(); return }
  // um produto só e nenhum prato pesado: o peso É a tela da Balança, o Voltar vai ao Menu
  if (pesando.value && umSoProduto.value && !pratosDaBalanca.value.length) { pesando.value = null; return }
  if (pesando.value) { e.preventDefault(); fecharPeso(); return }
  if (perguntaBebida.value) { e.preventDefault(); perguntaBebida.value = false; return }
  if (comBebida.value && tela.value === 'cardapio') { e.preventDefault(); voltarDaBebida(); return }
  // na lista da Balança com pratos já pesados, o Voltar reabre os pratos (no lugar do "Ver pratos", 21/12/2026)
  if (soBalanca.value && tela.value === 'cardapio' && pratosDaBalanca.value.length) { e.preventDefault(); perguntaBebida.value = true; return }
  const t = tela.value
  if (t === 'inicio') return
  // direto no cardápio (app da maquininha): o voltar leva ao Menu do app
  if (direto.value && t === 'cardapio' && !lida.value) return
  e.preventDefault()
  if (t === 'ler' && carrinho.value.length) voltarDaLeitura()
  else if (t === 'confirmar' && soBalanca.value && pratosDaBalanca.value.length) voltarDaLeitura() // não perde os pratos pesados (auditoria 24/12)
  else if (t === 'ler' || t === 'confirmar') tela.value = carrinho.value.length ? 'cardapio' : (lida.value ? 'menu' : 'inicio')
  else if (t === 'conta' || t === 'fechar') tela.value = 'menu'
  else if (t === 'semCartao') tela.value = 'ler'
  else if (t === 'vendido') novoPedido()
  else if (t === 'abrir' && carrinho.value.length) tela.value = 'ler'
  else if (t === 'abrir' && !soAbre.value) tela.value = 'menu'
  else if (t === 'cardapio' && lida.value && !soPedido.value) tela.value = 'menu'
  else voltarInicio()
}
onMounted(() => window.addEventListener('comanda:voltar', voltarUmPasso))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltarUmPasso))

/* ------------------------------------------------------------------ confirmar */

const pin = ref('')
const precisaPin = ref('')
const avisosConfirmar = computed(() => {
  const c = lida.value?.conta
  if (!c) return []
  const a: string[] = []
  const novoTotal = c.totalCents + totalCarrinho.value
  if (c.menorDeIdade && carrinho.value.some((i) => i.maior18)) a.push('Pulseira de MENOR DE 18: tem bebida alcoólica no pedido.')
  if (c.limiteCents && novoTotal > c.limiteCents) a.push(`Passa do limite da conta (${reais(c.limiteCents)}).`)
  if (estado.value?.config.avisoContaAltaCents && novoTotal > estado.value.config.avisoContaAltaCents) a.push(`Conta alta: vai a ${reais(novoTotal)}.`)
  return a
})

interface Feito { idLocal: string; lancamentoId?: string; nome: string; valorCents: number; totalCents?: number; naFila: boolean; em: Date; resumo: string }
const cancelando = ref(false)
const cancelado = ref<Feito | null>(null)
const feito = ref<Feito | null>(null)
const enviando = ref(false)
// leitura que chegou com a tela ocupada roda quando liberar (fica aqui: precisa de `enviando` já criado)
watch(() => enviando.value || carregando.value, (ocupada) => {
  if (ocupada || !pulseiraNaFila) return
  const p = pulseiraNaFila
  pulseiraNaFila = null
  if (Date.now() - p.em < 5000) aoLer(p.uid)
})
/* Balança: depois de lançar, volta sozinha pra lista (pausa se o atendente for cancelar) */
let voltaDaBalanca: ReturnType<typeof setTimeout> | undefined
const SEGUNDOS_VOLTA_BALANCA = 5
watch(() => [tela.value, cancelando.value] as const, ([t, c]) => {
  clearTimeout(voltaDaBalanca)
  if (soBalanca.value && (t === 'feito' || t === 'cancelado' || t === 'vendido') && !c) voltaDaBalanca = setTimeout(() => proximoDaBalanca(), SEGUNDOS_VOLTA_BALANCA * 1000)
})
onBeforeUnmount(() => clearTimeout(voltaDaBalanca))

const resumoCarrinho = () => carrinho.value.map((i) => `${i.quantidade}× ${i.nome}`).join(', ')
  + (clienteNome.value.trim() ? ` — para ${clienteNome.value.trim()}${mesaTexto.value ? `, ${mesaTexto.value}` : ''}` : '')

/*
 * 26/12/2026 (cobrança em dobro na Balança, 25/12): o pedido lançado ficava no carrinho na tela
 * "feito" e, 2 a 3 s depois, um 2º toque (pulseira ou "Só o prato") lançava os MESMOS pratos de novo
 * com outro idLocal. Lançou: o carrinho esvazia na hora, e nada mais tem o que reenviar.
 */
function esvaziarDepoisDeLancar() {
  carrinho.value = []
  perguntaBebida.value = false
  comBebida.value = false
}
async function confirmar() {
  const l = lida.value
  if (!l || !carrinho.value.length || enviando.value) return
  erro.value = ''
  enviando.value = true
  // pulseira sem conta: não precisa abrir antes — o servidor abre junto com o pedido (15/12/2026)
  const nomeDaConta = l.conta?.nome ?? (clienteNome.value.trim() || `Pulseira ${l.uid}`)
  const pedido = {
    // no caminho rápido a conta vem da cópia: o servidor acha a conta ATUAL pela pulseira
    idLocal: novoIdLocal(), uid: l.uid, comandaId: l.rapida || !l.conta ? null : l.conta.id,
    itens: carrinho.value.map((i) => ({ itemId: i.itemId, quantidade: i.quantidade, pesoGramas: i.pesoGramas ?? null, pesoBrutoGramas: i.pesoBrutoGramas ?? null })),
    mesa: mesaTexto.value || null, cliente: clienteNome.value.trim() || null, observacao: observacao.value || null, pontoId: pontoId.value || null,
    feitoEm: new Date().toISOString(), pin: pin.value || null,
  }
  const guardarNaFila = () => {
    enfileirar({
      pedido: { ...pedido, pin: undefined, semInternet: true } as any, nome: nomeDaConta, valorCents: totalCarrinho.value,
      resumo: carrinho.value.map((i) => `${i.quantidade}× ${i.nome}`).join(', '), tentativas: 0,
    })
    feito.value = { idLocal: pedido.idLocal, nome: nomeDaConta, valorCents: totalCarrinho.value, naFila: true, em: new Date(), resumo: resumoCarrinho() }
    esvaziarDepoisDeLancar()
    cancelando.value = false
    bip('ok')
    tela.value = 'feito'
  }
  try {
    if (l.daCopia || !online.value) { guardarNaFila(); return }
    // 3,5 s no máximo (era 5 s até 20/12): sem resposta, o pedido vai pra fila. Seguro: o servidor
    // reconhece o mesmo pedido pelo idLocal e não grava duas vezes se a primeira tentativa chegou
    const r = await chamar<{ resultados: any[] }>('/api/comandas/pedidos', { method: 'POST', body: { pedidos: [pedido] }, timeout: 3500 })
    const res = r.resultados[0]
    if (!res.ok && l.rapida && ['sem_conta', 'conta_fechada'].includes(res.codigo)) {
      // a cópia estava velha (conta fechou ou a pulseira trocou de dono): faz o caminho completo
      enviando.value = false
      await lerELancar(l.uid)
      return
    }
    if (!res.ok) {
      bip('erro')
      if (['limite', 'menor_de_idade'].includes(res.codigo)) { precisaPin.value = res.mensagem; return }
      erro.value = res.mensagem
      return
    }
    feito.value = { idLocal: pedido.idLocal, lancamentoId: res.lancamentoId, nome: res.nome, valorCents: totalCarrinho.value, totalCents: res.totalCents, naFila: false, em: new Date(), resumo: resumoCarrinho() }
    esvaziarDepoisDeLancar()
    cancelando.value = false
    bip('ok')
    tela.value = 'feito'
    sincronizar().catch(() => {})
  } catch (e) {
    if (ehFaltaDeRede(e)) {
      // Internet lenta (Wi-Fi ligado, resposta não veio) num pedido que quebra regra — bebida pra
      // menor, passa do limite (auditoria 19/12): NÃO vai pra fila como "lançado". Com internet o
      // servidor recusa esse pedido sem PIN, então nada foi gravado; o atendente tenta de novo.
      if (!semRedeNenhuma() && avisosConfirmar.value.some((a) => !a.startsWith('Conta alta')) && !pin.value) {
        bip('erro')
        erro.value = 'A internet está lenta e este pedido precisa do gerente. Nada foi lançado: tente de novo.'
        return
      }
      falhouARede(); guardarNaFila(); return
    }
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally { enviando.value = false }
}

/* ------------------------------------------------------------------ desfazer */

const agora = ref(Date.now())
let tique: ReturnType<typeof setInterval> | undefined
onMounted(() => { tique = setInterval(() => { agora.value = Date.now() }, 1000) })
onBeforeUnmount(() => clearInterval(tique))
const segundosParaDesfazer = computed(() => {
  if (!feito.value) return 0
  const prazo = (estado.value?.config.minutosParaDesfazer ?? 5) * 60
  return Math.max(0, prazo - Math.floor((agora.value - feito.value.em.getTime()) / 1000))
})

async function desfazer() {
  if (!feito.value) return
  erro.value = ''
  if (feito.value.naFila) {
    // ainda na fila: sai dela e, se já tiver chegado ao servidor, a sincronia cancela lá também
    if (desfazerDaFila(feito.value.idLocal)) {
      cancelado.value = feito.value
      feito.value = null
      tela.value = 'cancelado'
      sincronizar().catch(() => {})
      return
    }
  }
  try {
    await chamar(`/api/comandas/pedidos/${feito.value.lancamentoId ?? feito.value.idLocal}/desfazer`, { method: 'POST', body: { motivo: 'cancelado pelo atendente logo depois de lançar' } })
    cancelado.value = feito.value
    feito.value = null
    tela.value = 'cancelado'
    sincronizar().catch(() => {})
  } catch (e) { erro.value = mensagemDoErro(e) }
}

/* ------------------------------------------------------------------ fechar */

const aPagar = ref<{ id: string; numero: number; nome: string; faltaCents: number }[]>([])
const troco = ref(0)
function irFechar(conta?: any, grupo: any[] = []) {
  const c = conta ?? lida.value?.conta
  if (!c) return
  aPagar.value = [{ id: c.id, numero: c.numero, nome: c.nome, faltaCents: c.faltaCents ?? c.totalCents }]
  grupoParaJuntar.value = grupo.filter((g: any) => g.id !== c.id && g.situacao === 'aberta' && g.faltaCents > 0)
  tela.value = 'fechar'
}
const grupoParaJuntar = ref<any[]>([])
function pagarGrupoJunto() {
  aPagar.value = [...aPagar.value, ...grupoParaJuntar.value.map((g) => ({ id: g.id, numero: g.numero, nome: g.nome, faltaCents: g.faltaCents }))]
  grupoParaJuntar.value = []
}
async function fecharSemValor() {
  const c = aPagar.value[0]
  try {
    await chamar(`/api/comandas/conta/${c.id}/pagar`, { method: 'POST', body: { pagamentos: [], fechar: true } })
    troco.value = 0
    tela.value = 'pago'
  } catch (e) { erro.value = mensagemDoErro(e) }
}
function pago(r: { trocoCents: number }) {
  troco.value = r.trocoCents
  bip('ok')
  tela.value = 'pago'
  sincronizar().catch(() => {})
}

/* ------------------------------------------------------------------ venda sem cartão */

/*
 * 20/12/2026 (dono): "chegou uma criança, não quer passar pelo cartão: faz o pedido, já faz o
 * pagamento e já foi. Já registrou." Na tela de encostar a pulseira, "Venda avulsa" (nome de
 * 25/12/2026) leva direto ao pagamento. O servidor grava pedido + pagamento juntos, numa conta própria já paga
 * (`venda-sem-cartao.post.ts`). Precisa de internet: sem ela não há como confirmar o pagamento.
 *
 * DESLIGADA em 25/12/2026, à tarde (dono): "não terá mais venda avulsa: consumiu, passou no cartão
 * e paga no final". Só o botão some; o servidor continua aceitando para não perder a venda já paga
 * numa maquininha que ainda não trocou de tela. Para voltar: `true`.
 */
const VENDA_AVULSA: boolean = false
const vendaSemCartao = ref<{ idLocal: string; idadeOk: boolean } | null>(null)
const temMais18 = computed(() => carrinho.value.some((i) => i.maior18))
// computed (não um array escrito no template): a cada segundo a tela redesenha, e um array novo
// faria o Pagamento recomeçar do zero no meio da escolha
const contaSemCartao = computed(() => vendaSemCartao.value
  ? [{ id: vendaSemCartao.value.idLocal, numero: 0, nome: 'Venda avulsa', faltaCents: totalCarrinho.value }] : [])
const vendido = ref<{ numero: number; nome: string; totalCents: number; trocoCents: number; resumo: string; linhas: { qtd: number; nome: string; valorCents: number }[] } | null>(null)
function irSemCartao() {
  if (!VENDA_AVULSA || !carrinho.value.length) return
  if (!online.value) { bip('erro'); erro.value = 'Sem internet: a venda avulsa precisa de internet. Use o cartão do cliente.'; return }
  erro.value = ''
  vendaSemCartao.value = { idLocal: novoIdLocal(), idadeOk: !temMais18.value }
  tela.value = 'semCartao'
}
function pedidoSemCartao() {
  const v = vendaSemCartao.value
  if (!v) throw new Error('Venda perdida. Escolha os itens de novo.')
  return {
    idLocal: v.idLocal, uid: null, comandaId: null,
    itens: carrinho.value.map((i) => ({ itemId: i.itemId, quantidade: i.quantidade, pesoGramas: i.pesoGramas ?? null, pesoBrutoGramas: i.pesoBrutoGramas ?? null })),
    mesa: mesaTexto.value || null, cliente: clienteNome.value.trim() || null, observacao: observacao.value || null, pontoId: pontoId.value || null,
    feitoEm: new Date().toISOString(),
  }
}
async function pagarSemCartao(p: { forma: string; valorCents: number; recebidoCents?: number }, chave: string) {
  const r = await chamar<{ conta: any }>('/api/comandas/venda-sem-cartao', { method: 'POST', body: { pedido: pedidoSemCartao(), pagamentos: [p], chave }, timeout: 15_000 })
  guardarVendido(r.conta)
}
/*
 * Pix com QR Code (25/12/2026, dono): escolheu Pix → a tela mostra o QR com o valor e espera o banco
 * confirmar; a venda entra sozinha (`pix-maquininha.ts`). "Registrar sem o QR" é o de antes, pra
 * quem pagou na plaquinha.
 */
const pixQr = ref<ReturnType<typeof pedidoSemCartao> | null>(null)
watch(tela, (t) => { if (t !== 'semCartao') pixQr.value = null })
function pixCaiu(conta: any) {
  pixQr.value = null
  guardarVendido(conta)
  vendaPaga({ trocoCents: 0 })
}
async function pixSemQr() {
  pixQr.value = null
  erro.value = ''
  try {
    await pagarSemCartao({ forma: 'pix', valorCents: totalCarrinho.value }, `pix-manual:${vendaSemCartao.value?.idLocal}`)
    vendaPaga({ trocoCents: 0 })
  } catch (e) { bip('erro'); erro.value = mensagemDoErro(e) }
}
function guardarVendido(conta: any) {
  vendido.value = {
    numero: conta?.numero ?? 0, nome: conta?.nome ?? 'Venda avulsa', totalCents: totalCarrinho.value, trocoCents: 0, resumo: resumoCarrinho(),
    linhas: carrinho.value.map((i) => ({ qtd: i.quantidade, nome: i.nome, valorCents: i.precoCents * i.quantidade })),
  }
}
function vendaPaga(r: { trocoCents: number }) {
  if (vendido.value) vendido.value.trocoCents = r.trocoCents
  vendaSemCartao.value = null
  limparPedido()
  bip('ok')
  tela.value = 'vendido'
  sincronizar().catch(() => {})
}
const temImpressora = ref(false)
onMounted(() => { temImpressora.value = mostrarImprimir() })
const imprimindo = ref(false)
async function imprimirVenda() {
  const v = vendido.value
  if (!v) return
  imprimindo.value = true
  erro.value = ''
  try {
    await imprimirVia({
      titulo: 'Comprovante - venda paga', conta: v.numero, cliente: v.nome, linhas: v.linhas,
      extras: v.trocoCents ? [{ rotulo: 'Troco', valorCents: v.trocoCents }] : [],
      totalRotulo: 'Total pago', totalCents: v.totalCents,
    })
  } catch (e) { erro.value = mensagemDoErro(e) } finally { imprimindo.value = false }
}

/* ------------------------------------------------------------------ conta aberta agora */

function contaAberta(conta: any) {
  bip('ok')
  lida.value = { uid: lida.value!.uid, tipo: 'em_uso', conta, grupo: [], podeFechar: false, daCopia: false }
  sincronizar().catch(() => {})
  if (carrinho.value.length) lancarNaConta()
  else tela.value = 'menu'
}

const grupoDe = (l: Leitura | null) => l?.conta && l.conta.nome !== l.conta.responsavelNome ? l.conta.responsavelNome : ''
</script>

<template>
  <!-- o cardápio usa a largura toda (alinhado com a faixa de cima); as outras telas ficam no meio -->
  <div :class="tela === 'cardapio' ? 'w-full' : 'mx-auto max-w-4xl'">
    <p v-if="erro" class="faixa-erro mb-4" data-parte="erro">{{ erro }}</p>

    <!-- INÍCIO -->
    <section v-if="tela === 'inicio'" class="space-y-4">
      <template v-if="!soAbre">
      <div v-if="pontoAtual && !trocandoLocal" class="flex min-h-[52px] items-center justify-between gap-3 rounded-card border border-linha bg-white px-4" data-parte="ponto-de-venda">
        <p class="min-w-0 truncate text-base"><span class="text-ink-600">Local:</span> <b class="text-ink-900">{{ pontoAtual.nome }}</b></p>
        <button v-if="!pontoFixo || (estado?.pontos.length ?? 0) > 1 || estado?.eu.nivel === 'gerente'" type="button" data-acao="trocar-local"
                class="shrink-0 rounded-card px-3 py-2 text-sm font-semibold text-acao" @click="trocandoLocal = true">Trocar</button>
      </div>
      <div v-else class="card p-5" data-parte="ponto-de-venda">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Ponto de venda</p>
            <p class="titulo mt-0.5 text-lg font-semibold">{{ pontoAtual?.nome ?? 'Onde este tablet atende?' }}</p>
          </div>
          <div class="flex items-center gap-2">
            <span v-if="pontoFixo" class="selo-neutro">Definido pelo dono</span>
            <span v-else-if="pontoAtual" class="selo-ok">Selecionado</span>
            <span v-else class="selo-alerta">Escolha um</span>
            <button v-if="estado?.eu.nivel === 'gerente'" type="button" data-acao="gerenciar-locais" class="btn-secundario px-3 py-1.5 text-sm"
                    @click="abrirLocais">Gerenciar locais</button>
          </div>
        </div>
        <div v-if="!pontoFixo || (estado?.pontos.length ?? 0) > 1" class="mt-4 flex flex-wrap gap-2">
          <button v-for="(p, i) in estado?.pontos" :key="p.id" type="button" :style="larguraDoLocal[i]"
                  class="flex min-h-[52px] shrink-0 grow-0 basis-[var(--l)] items-center justify-center gap-2 rounded-card border px-3 text-center text-sm font-semibold transition sm:basis-[var(--l-sm)]"
                  :class="pontoId === p.id ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800 hover:border-acao'"
                  @click="pontoId = p.id; trocandoLocal = false">
            <svg v-if="pontoId === p.id" viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
            {{ p.nome }}
          </button>
        </div>
        <p v-if="!estado?.pontos.length" class="mt-3 text-sm text-ink-600">Nenhum local cadastrado. Toque em "Gerenciar locais" para criar.</p>
      </div>

      </template>
      <ModalLateral v-if="gerindoLocais" titulo="Locais de venda" @fechar="gerindoLocais = false">
        <div class="space-y-6">
          <form class="space-y-2" @submit.prevent="criarLocal">
            <label class="rotulo" for="novo-local">Adicionar local</label>
            <div class="flex gap-2">
              <input id="novo-local" v-model="novoLocal" class="campo flex-1" placeholder="Ex.: Quiosque da piscina" maxlength="60">
              <button type="submit" class="btn-primario" :disabled="!novoLocal.trim() || salvandoLocal">Adicionar</button>
            </div>
            <p class="text-xs text-ink-600">O local novo vende tudo do cardápio. Para escolher o que ele vende, use Gestão → Configurações → Locais de venda.</p>
          </form>

          <div>
            <p class="rotulo">Locais cadastrados ({{ estado?.pontos.length ?? 0 }})</p>
            <ul class="mt-2 divide-y divide-linha rounded-card border border-linha">
              <li v-for="p in estado?.pontos" :key="p.id" class="p-3">
                <!-- renomear -->
                <form v-if="renomeando?.id === p.id" class="flex gap-2" @submit.prevent="renomearLocal">
                  <input v-model="renomeando.nome" class="campo flex-1" maxlength="60" aria-label="Novo nome do local">
                  <button type="button" class="btn-secundario px-3" @click="renomeando = null">Cancelar</button>
                  <button type="submit" class="btn-primario px-3" :disabled="!renomeando.nome.trim() || salvandoLocal">Salvar</button>
                </form>
                <!-- confirmar exclusão -->
                <div v-else-if="excluindo?.id === p.id" class="space-y-2">
                  <p class="text-sm"><b>Excluir {{ p.nome }}?</b> Ele some dos tablets. As vendas que já foram feitas nele continuam nos relatórios.</p>
                  <div class="flex justify-end gap-2">
                    <button type="button" class="btn-secundario px-3" @click="excluindo = null">Não</button>
                    <button type="button" class="btn-primario bg-danger-600 px-3 hover:bg-danger-600" :disabled="salvandoLocal" @click="excluirLocal">Sim, excluir</button>
                  </div>
                </div>
                <div v-else class="flex items-center justify-between gap-2">
                  <span class="font-semibold text-ink-900">{{ p.nome }}<span v-if="pontoId === p.id" class="ml-2 text-xs font-normal text-acao">este tablet</span></span>
                  <span class="flex gap-1">
                    <button type="button" class="rounded-card px-3 py-1.5 text-sm font-semibold text-acao hover:bg-acao-claro"
                            @click="renomeando = { id: p.id, nome: p.nome }; excluindo = null">Renomear</button>
                    <button type="button" class="rounded-card px-3 py-1.5 text-sm font-semibold text-danger-600 hover:bg-ink-50"
                            @click="excluindo = { id: p.id, nome: p.nome }; renomeando = null">Excluir</button>
                  </span>
                </div>
              </li>
            </ul>
          </div>
          <p v-if="erroLocal" class="faixa-erro">{{ erroLocal }}</p>
        </div>
      </ModalLateral>
      <!-- o cartão da pulseira aparece sempre: a maquininha em pé tem NFC (15/12/2026) -->
      <div class="card flex flex-col items-center gap-2 px-6 py-10 text-center">
        <div class="flex h-16 w-16 items-center justify-center rounded-full bg-acao-claro text-acao" :class="carregando ? 'animate-pulse' : ''">
          <svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo mt-1 text-xl font-bold">Encoste a pulseira no leitor</p>
        <p class="text-sm text-ink-600">{{ soAbre ? 'para abrir a conta do cliente (depois, o QR do ingresso).' : soPedido ? 'para lançar o pedido ou ver a conta.' : 'para ver a conta, lançar pedido ou fechar.' }}</p>
      </div>
      <div v-if="!soAbre" class="grid gap-3" :class="soPedido || noAppDoTablet ? '' : 'sm:grid-cols-[2fr_1fr]'">
        <button type="button" data-acao="novo-pedido" class="btn-primario min-h-[64px] whitespace-normal text-center text-lg" :class="pontoAtual ? '' : 'opacity-50'" @click="novoPedido">
          {{ pontoAtual ? '+ Novo pedido (escolher itens)' : 'Escolha o local acima' }}
        </button>
        <NuxtLink v-if="!soPedido && !noAppDoTablet" :to="noAppDoTablet ? { query: { aba: 'pagar' } } : '/admin/comandas/pagar'" data-acao="pagar" class="btn-secundario flex min-h-[64px] items-center justify-center text-lg">Pagar conta</NuxtLink>
      </div>
    </section>

    <!-- MENU DA PULSEIRA -->
    <section v-else-if="tela === 'menu' && lida" class="space-y-4">
      <div v-if="lida.tipo === 'em_uso' && lida.conta" class="card p-6 text-center">
        <p class="text-sm font-semibold text-ink-600">Pulseira {{ lida.uid }} · conta nº {{ lida.conta.numero }}</p>
        <p class="titulo mt-1 text-4xl font-bold text-ink-900" data-parte="nome-cliente">{{ lida.conta.nome }}</p>
        <p v-if="grupoDe(lida)" class="mt-1 text-lg text-ink-700">grupo de <b>{{ grupoDe(lida) }}</b></p>
        <p class="mt-3 text-lg">Conta: <b class="titulo text-2xl">{{ reais(lida.conta.totalCents) }}</b>
          <span v-if="lida.conta.limiteCents" class="text-sm text-ink-600"> · limite {{ reais(lida.conta.limiteCents) }}</span></p>
        <p v-if="lida.conta.abertaEm" class="text-sm text-ink-600">aberta {{ dataHora(lida.conta.abertaEm) }}</p>
        <p v-if="lida.conta.menorDeIdade" class="selo-alerta mt-2">Menor de 18</p>
        <p v-if="lida.daCopia" class="faixa-aviso mt-3">Sem internet: valor aproximado, da última atualização do tablet.</p>
      </div>
      <div v-else-if="['livre', 'nao_cadastrada'].includes(lida.tipo)" class="card p-6 text-center">
        <p class="text-sm font-semibold text-ink-600">Pulseira {{ lida.uid }}</p>
        <p class="titulo mt-1 text-3xl font-bold">Cartão livre</p>
        <p class="mt-2 text-ink-600">Ainda não está registrado em nenhuma pessoa. Para usar, registre primeiro: Abrir conta → Entregar cartão.</p>
      </div>
      <div v-else class="card p-6 text-center">
        <p class="titulo text-2xl font-bold text-erro">Não dá para usar esta pulseira</p>
        <p class="mt-2">{{ SITUACAO_RUIM[lida.tipo] ?? 'Situação desconhecida.' }}</p>
        <p v-if="lida.motivo" class="mt-1 text-sm text-ink-600">{{ lida.motivo }}</p>
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <template v-if="lida.tipo === 'em_uso' && soAbre">
          <div class="card flex min-h-[72px] items-center justify-center p-3 text-center text-sm text-ink-700">Esta pulseira já tem conta aberta. Pode entregar ao cliente.</div>
          <button type="button" class="btn-secundario min-h-[72px] text-xl" :disabled="lida.daCopia" @click="tela = 'conta'">Ver conta</button>
        </template>
        <template v-else-if="lida.tipo === 'em_uso'">
          <button type="button" data-acao="adicionar" class="btn-primario min-h-[72px] text-xl" @click="adicionarNaConta">+ Adicionar pedido</button>
          <!-- no app, Ver conta e Fechar conta saíram daqui (21/12/2026, dono): consultar é no Ler cartão, fechar no Receber -->
          <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[72px] text-xl" :disabled="lida.daCopia" @click="tela = 'conta'">Ver conta</button>
          <template v-if="soPedido || noAppDoTablet" />
          <button v-else-if="lida.podeFechar" type="button" class="btn-secundario min-h-[72px] text-xl" :disabled="lida.daCopia" @click="irFechar()">Fechar conta</button>
          <div v-else class="card flex min-h-[72px] items-center justify-center p-3 text-center text-sm text-ink-700">Para fechar, mande o cliente ao caixa.</div>
        </template>
        <div v-else-if="soPedido && ['livre', 'nao_cadastrada'].includes(lida.tipo)" class="card flex min-h-[72px] items-center justify-center p-3 text-center text-sm text-ink-700">
          Cartão não registrado. Registre primeiro: Abrir conta → Entregar cartão.
        </div>
        <template v-else-if="['livre', 'nao_cadastrada'].includes(lida.tipo)">
          <button v-if="!soPedido" type="button" data-acao="abrir-conta" class="btn-secundario min-h-[72px] text-lg" :disabled="!online" @click="tela = 'abrir'">Ligar ao ingresso</button>
        </template>
        <button v-if="!noAppDoTablet" type="button" data-acao="voltar" class="btn-secundario min-h-[72px] text-xl" @click="voltarInicio">Voltar</button>
      </div>
    </section>

    <!-- CARDÁPIO -->
    <!-- BALANÇA (19/12/2026, dono): opção própria do Menu. Escolhe o produto → peso → pulseira. -->
    <section v-else-if="tela === 'cardapio' && soBalanca && !comBebida" class="space-y-3" data-parte="balanca">
      <div class="flex items-center gap-3">
        <span class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE_BALANCA" /></svg>
        </span>
        <div>
          <p class="titulo text-xl font-bold leading-tight">O que vai pesar?</p>
          <p class="text-sm text-ink-600">Toque no produto e digite o peso da balança</p>
        </div>
      </div>
      <!-- os 3 passos sempre à vista (20/12/2026, dono: "mais interativo, mais simples") -->
      <ol class="flex items-center gap-1.5 text-xs font-bold" data-parte="balanca-passos">
        <li class="flex items-center gap-1 rounded-full bg-acao px-2.5 py-1 text-white"><span>1</span> Produto</li>
        <li class="h-px flex-1 bg-linha-forte" aria-hidden="true" />
        <li class="flex items-center gap-1 rounded-full bg-ink-200 px-2.5 py-1 text-ink-700"><span>2</span> Peso</li>
        <li class="h-px flex-1 bg-linha-forte" aria-hidden="true" />
        <li class="flex items-center gap-1 rounded-full bg-ink-200 px-2.5 py-1 text-ink-700"><span>3</span> Cartão</li>
      </ol>
      <p v-if="erro" class="faixa-erro">{{ erro }}</p>
      <div v-if="pratosDaBalanca.length" class="flex items-center gap-2 rounded-card bg-acao-claro px-3 py-2" data-parte="pratos-ja-pesados">
        <p class="min-w-0 flex-1 text-sm leading-tight text-ink-800"><b>{{ pratosDaBalanca.length }} {{ pratosDaBalanca.length === 1 ? 'prato pesado' : 'pratos pesados' }}</b> · <span class="valor-inteiro">{{ reais(totalDosPratos) }}</span><br>Toque no produto do próximo prato</p>
        <!-- "Ver pratos" saiu do app (21/12/2026, dono: não fazia sentido): o Voltar de cima volta aos pratos -->
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[44px] shrink-0 px-3" data-acao="ver-pratos" @click="perguntaBebida = true">Ver pratos</button>
      </div>
      <!-- produtos com FOTO, 2 por linha, toque grande -->
      <div v-if="itensPorPeso.length" class="grid grid-cols-2 gap-3">
        <button v-for="i in itensPorPeso" :key="i.id" type="button" data-acao="pesar"
                class="flex flex-col overflow-hidden rounded-card border border-linha bg-white text-center shadow-sm transition-transform active:scale-[0.96] active:border-acao"
                @click="abrirPeso(i)">
          <!-- foto grande e tudo centralizado (24/12/2026, dono: "coloca fotos, centralizada, tudo certo") -->
          <FotoDoItem :item="i" :categoria="catDoItem(i.categoriaId)" :tamanho="64" class="h-32 w-full bg-gradient-to-b from-ink-50 to-white" />
          <span class="flex flex-1 flex-col items-center gap-1 p-2.5">
            <span class="break-words font-bold leading-tight text-ink-900 line-clamp-2">{{ i.nome }}</span>
            <span class="mt-auto flex items-baseline justify-center gap-1">
              <span class="titulo text-lg font-bold text-acao tabular-nums">{{ reais(i.precoCents) }}</span>
              <span class="text-xs font-semibold text-ink-600">o kg</span>
            </span>
          </span>
        </button>
      </div>
      <p v-else class="card p-6 text-center text-ink-600">Nenhum produto vendido por quilo. Cadastre no painel marcando "vendido ao quilo".</p>
    </section>

    <section v-else-if="tela === 'cardapio'" class="grid items-start gap-5 pb-24 lg:grid-cols-[minmax(0,1fr)_360px] lg:pb-0">
      <div class="min-w-0 space-y-3 sm:space-y-4">
        <!-- Balança + bebida: o prato já está no pedido; aqui só escolhe o que vai beber -->
        <div v-if="comBebida" class="flex items-center gap-2 rounded-card bg-acao-claro px-3 py-2.5" data-parte="bebida-aviso">
          <!-- no app da maquininha o "Voltar" do topo já volta à pergunta (21/12/2026): sem botão repetido aqui -->
          <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[44px] shrink-0 px-3" data-acao="bebida-voltar" @click="voltarDaBebida">‹ Voltar</button>
          <p class="min-w-0 flex-1 text-sm leading-tight text-ink-800"><b>{{ pratosDaBalanca.length > 1 ? `${pratosDaBalanca.length} pratos já no pedido.` : 'Prato já no pedido.' }}</b> Escolha o que mais vai querer e toque em Continuar.</p>
        </div>
        <!-- topo: local, conta e busca (celular: sem o título grande, só o local numa linha) -->
        <div class="flex flex-wrap items-center gap-2 sm:gap-3">
          <div class="min-w-0 flex-1">
            <p class="titulo hidden text-2xl font-bold sm:block">Novo pedido</p>
            <p v-if="direto && lida?.conta" class="truncate text-sm text-ink-600">Na conta de <b>{{ lida.conta.nome }}</b> (nº {{ lida.conta.numero }})</p>
            <p v-else-if="!direto" class="truncate text-sm text-ink-600">{{ pontoAtual?.nome }}<span v-if="lida?.conta"> · na conta de <b>{{ lida.conta.nome }}</b> (nº {{ lida.conta.numero }})</span></p>
          </div>
          <div class="flex w-full gap-2 sm:w-auto">
            <div class="relative flex-1 sm:w-64 sm:flex-none">
              <svg viewBox="0 0 24 24" class="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-500" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input v-model="buscaItem" class="campo min-h-[44px] pl-10 sm:min-h-[48px]" placeholder="Buscar produto" autocomplete="off">
            </div>
            <!-- gerente cadastra produto novo sem caçar a tela -->
            <NuxtLink v-if="estado?.eu.nivel === 'gerente' && !noAppDoTablet" :to="{ path: '/admin/comandas', query: { aba: 'produtos', novo: '1' } }"
                      class="btn-secundario flex min-h-[48px] shrink-0 items-center whitespace-nowrap px-4" data-acao="cadastrar-produto">+ Produto</NuxtLink>
          </div>
        </div>


        <!-- categorias -->
        <!-- celular: uma fila que rola de lado; tablet pra cima: linhas iguais, sem buraco no fim -->
        <div v-if="!buscaItem.trim()" ref="faixaCategorias" class="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 sem-barra sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" data-parte="categorias">
          <button type="button" :style="larguraDaCategoria[0]"
                  class="flex min-h-[40px] shrink-0 items-center gap-2.5 whitespace-nowrap rounded-full border px-4 text-[15px] font-semibold transition sm:min-h-[56px] sm:min-w-0 sm:basis-[var(--l-sm)] sm:justify-center sm:rounded-card sm:text-base"
                  :class="!categoria ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800 hover:border-acao'" @click="categoria = ''">
            <span class="hidden sm:inline-flex"><ComandaIcone icone="🍽️" :tamanho="30" /></span> Tudo
          </button>
          <button v-for="(c, i) in categoriasDoLocal" :key="c.id" type="button" :style="larguraDaCategoria[i + 1]"
                  class="flex min-h-[40px] shrink-0 items-center gap-2.5 whitespace-nowrap rounded-full border px-4 text-[15px] font-semibold transition sm:min-h-[56px] sm:min-w-0 sm:basis-[var(--l-sm)] sm:justify-center sm:rounded-card sm:text-base"
                  :class="categoria === c.id ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-800 hover:border-acao'" @click="categoria = c.id">
            <span class="hidden sm:inline-flex"><ComandaIcone :icone="iconeDaCategoria(c)" :tamanho="30" /></span> <span class="truncate">{{ c.nome }}</span>
          </button>
        </div>

        <!-- produtos, separados por categoria (arrastar para o lado troca a categoria) -->
        <div class="space-y-3 sm:space-y-4" data-parte="produtos" @touchstart.passive="comecouToque" @touchend="terminouToque">
        <div v-for="g in gruposVisiveis" :key="g.id" class="space-y-2">
          <p v-if="!categoria || buscaItem.trim()" class="flex items-center gap-2 pt-1 text-xs font-bold uppercase tracking-wide text-ink-600 sm:text-sm">
            <span class="hidden sm:inline-flex"><ComandaIcone :icone="g.icone" :tamanho="22" /></span>{{ g.nome }}
          </p>
          <!-- celular: 3 por linha, lado a lado (foto em cima, nome e preço embaixo) -->
          <div class="grid grid-cols-3 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-3">
            <div v-for="i in g.itens" :key="i.id" class="relative">
              <button type="button" data-parte="produto"
                      class="flex h-full w-full flex-col items-stretch overflow-hidden rounded-card border bg-white text-left shadow-sm transition-transform active:scale-[0.97] disabled:opacity-40"
                      :class="qtdNoCarrinho(i.id) ? 'border-acao ring-2 ring-acao' : 'border-linha hover:border-acao hover:shadow'" @click="por(i)">
                <!-- UMA foto por produto (antes eram duas, uma escondida: a maquininha baixava as duas); celular: menor -->
                <FotoDoItem :item="i" :categoria="catDoItem(i.categoriaId)" :tamanho="telaLarga ? 76 : 40" class="h-16 w-full bg-gradient-to-b from-ink-50 to-white sm:h-28" />
                <span class="flex w-full min-w-0 flex-1 flex-col justify-between gap-0.5 px-2 pb-2 pt-1 sm:gap-1 sm:px-3 sm:pb-3 sm:pt-0">
                  <span class="line-clamp-2 min-h-[2.1rem] text-[13px] font-semibold leading-tight text-ink-900 sm:min-h-[2.5rem] sm:text-base">{{ i.nome }}<span v-if="i.maior18" class="ml-1.5 text-[11px] font-bold text-ink-600 sm:hidden">+18</span></span>
                  <span class="flex items-center justify-between gap-2">
                    <span class="titulo min-w-0 font-bold text-acao sm:text-lg" :class="tamanhoDoPreco(i.precoCents)"><span class="valor-inteiro">{{ reais(i.precoCents) }}</span><span v-if="i.porPeso" class="text-xs font-semibold"> o kg</span></span>
                  </span>
                </span>
                <span v-if="i.maior18" class="absolute left-2 top-2 hidden rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-bold text-ink-700 shadow-sm ring-1 ring-linha sm:block">+18</span>
              </button>
              <!--
                já no pedido (20/12/2026, dono: "não estou conseguindo apertar direito nesse menos"): o "−"
                de 32 px errado por pouco caía no card e PUNHA mais um. Agora a foto inteira vira o botão de
                tirar (faixa de cima, do tamanho da foto); o nome e o preço embaixo continuam pondo.
                21/12/2026 (dono: "difícil de entender quando vai colocar 1 a mais"): tocar de novo na foto
                TIRAVA em vez de pôr, e não havia "+" à vista. A faixa da foto vira − | quantidade | +,
                cada lado com metade da largura; o nome e o preço embaixo continuam pondo mais um.
              -->
              <div v-if="qtdNoCarrinho(i.id)" data-parte="quantidade"
                   class="absolute inset-x-0 top-0 flex h-16 touch-manipulation items-stretch overflow-hidden rounded-t-card bg-acao/90 text-white sm:h-28">
                <button type="button" data-parte="tirar-um" class="flex flex-1 items-center justify-start pl-1 transition active:bg-acao-escuro sm:pl-3"
                        :aria-label="`Tirar um ${i.nome}`" @click.stop="tirar(i.id)">
                  <span class="flex h-8 w-8 items-center justify-center rounded-full bg-white text-acao shadow sm:h-12 sm:w-12">
                    <svg viewBox="0 0 24 24" class="h-5 w-5 sm:h-6 sm:w-6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M5 12h14" /></svg>
                  </span>
                </button>
                <span class="pointer-events-none flex min-w-[1.25rem] items-center justify-center px-0.5 text-xl font-bold tabular-nums sm:text-3xl" data-parte="qtd">{{ qtdNoCarrinho(i.id) }}</span>
                <button type="button" data-parte="por-um" class="flex flex-1 items-center justify-end pr-1 transition active:bg-acao-escuro sm:pr-3"
                        :aria-label="`Pôr mais um ${i.nome}`" @click.stop="por(i)">
                  <span class="flex h-8 w-8 items-center justify-center rounded-full bg-white text-acao shadow sm:h-12 sm:w-12">
                    <svg viewBox="0 0 24 24" class="h-5 w-5 sm:h-6 sm:w-6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
        <p v-if="!gruposVisiveis.length" class="card p-8 text-center text-ink-600">
          {{ buscaItem.trim() ? `Nenhum produto com "${buscaItem.trim()}".` : 'Este local ainda não tem produtos. Cadastre em Gestão → Produtos.' }}
        </p>
        </div>
      </div>

      <!-- o pedido -->
      <aside class="card hidden h-fit space-y-3 p-4 lg:sticky lg:top-24 lg:block">
        <div class="flex items-center justify-between">
          <p class="titulo text-lg font-bold">Pedido</p>
          <span v-if="qtdCarrinho" class="selo-neutro">{{ qtdCarrinho }} item(ns)</span>
        </div>
        <p v-if="!carrinho.length" class="rounded-card bg-ink-50 p-4 text-center text-sm text-ink-600">Toque nos produtos para adicionar.</p>
        <ul class="max-h-[50vh] space-y-2 overflow-y-auto">
          <li v-for="c in carrinho" :key="c.chave" class="flex items-center gap-2 rounded-card bg-ink-50 p-2">
            <FotoDoItem :item="estado!.itens.find((x) => x.id === c.itemId) ?? { nome: c.nome }" :categoria="catDoItem(estado!.itens.find((x) => x.id === c.itemId)?.categoriaId ?? '')" :tamanho="34" class="h-10 w-10 shrink-0 rounded-card" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-semibold leading-tight">{{ c.nome }}</span>
              <span class="text-xs text-ink-600">{{ reais(c.precoCents * c.quantidade) }}</span>
            </span>
            <button type="button" class="flex h-9 w-9 items-center justify-center rounded-full border border-linha bg-white text-lg font-bold" :aria-label="`Tirar um ${c.nome}`" @click="tirarLinha(c.chave)">−</button>
            <template v-if="!c.pesoGramas">
              <span class="w-6 text-center font-bold">{{ c.quantidade }}</span>
              <button type="button" class="flex h-9 w-9 items-center justify-center rounded-full border border-linha bg-white text-lg font-bold" :aria-label="`Mais um ${c.nome}`" @click="c.quantidade++">+</button>
            </template>
          </li>
        </ul>
        <input v-model="observacao" class="campo" placeholder="Observação (ex.: sem gelo, bem passado)">
        <p class="flex items-baseline justify-between border-t border-linha pt-3"><span class="font-semibold">Total</span><b class="titulo text-2xl">{{ reais(totalCarrinho) }}</b></p>
        <button type="button" data-acao="continuar" class="btn-primario min-h-[60px] w-full text-lg" :disabled="!carrinho.length" @click="continuar">Continuar</button>
        <button type="button" class="w-full py-2 text-sm font-semibold text-ink-600 hover:text-erro" @click="voltarInicio">Cancelar pedido</button>
      </aside>

      <!-- celular/tablet em pé: o pedido vira uma barra embaixo -->
      <div class="fixed inset-x-0 bottom-0 z-30 border-t border-linha bg-white p-3 shadow-lg lg:hidden">
        <input v-if="carrinho.length && (vendoObservacao || observacao)" v-model="observacao" class="campo mb-2" placeholder="Observação (ex.: sem gelo)">
        <button v-else-if="carrinho.length" type="button" data-acao="observacao" class="mb-2 text-sm font-semibold text-acao" @click="vendoObservacao = true">+ Observação</button>
        <div class="flex items-center gap-3">
          <button type="button" class="btn-secundario min-h-[52px] shrink-0 px-3 sm:min-h-[56px]" @click="voltarInicio">Cancelar</button>
          <div class="min-w-0 flex-1 text-right"><p class="text-xs text-ink-600">{{ qtdCarrinho }} item(ns)</p><p class="titulo whitespace-nowrap font-bold sm:text-xl" :class="letraDoValor(totalCarrinho, 'text-lg', 'text-sm', 'text-xs')">{{ reais(totalCarrinho) }}</p></div>
          <button type="button" class="btn-primario min-h-[52px] shrink-0 px-3 text-lg sm:min-h-[56px] sm:px-6" :disabled="!carrinho.length" @click="continuar">Continuar</button>
        </div>
      </div>
    </section>

    <!-- LER PULSEIRA (pedido primeiro) -->
    <section v-else-if="tela === 'ler'" class="space-y-4">
      <!-- em cima do cartão: na tela da maquininha (360x640) embaixo ele sumia da vista (14/12/2026) -->
      <div class="card flex flex-col items-center gap-3 p-6 text-center sm:p-10">
        <div class="flex h-16 w-16 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao sm:h-24 sm:w-24">
          <svg viewBox="0 0 24 24" class="h-8 w-8 sm:h-12 sm:w-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-xl font-bold sm:text-2xl">Agora encoste a pulseira do cliente</p>
        <p class="text-ink-600">{{ qtdCarrinho }} item(ns) · {{ reais(totalCarrinho) }} — entra na conta da pulseira</p>
        <p v-if="carregando || enviando" class="titulo animate-pulse text-xl font-bold text-acao">Pulseira lida · lançando…</p>
      </div>
      <!-- Venda avulsa (25/12/2026, dono): sem pulseira, recebe na hora (Pix, débito, crédito, dinheiro) -->
      <button v-if="VENDA_AVULSA" type="button" data-acao="venda-avulsa" class="btn-secundario flex min-h-[64px] w-full flex-col items-center justify-center gap-0.5 border-acao text-acao" :disabled="carregando || enviando" @click="irSemCartao">
        <span class="text-lg font-bold">Venda avulsa</span>
        <span class="text-xs font-normal text-ink-600">sem pulseira · recebe {{ reais(totalCarrinho) }} agora</span>
      </button>
      <!-- o resumo do pedido, pra conferir com o cliente antes de encostar (19/12/2026) -->
      <div class="card p-4" data-parte="resumo-pedido">
        <ul class="max-h-[34vh] divide-y divide-linha overflow-y-auto">
          <li v-for="i in carrinho" :key="i.chave" class="flex items-baseline justify-between gap-3 py-2 text-base">
            <span class="min-w-0"><b>{{ i.quantidade }}×</b> {{ i.nome }}</span>
            <span class="shrink-0 font-semibold">{{ reais(i.precoCents * i.quantidade) }}</span>
          </li>
        </ul>
        <div class="mt-2 flex items-baseline justify-between border-t border-linha pt-3">
          <span class="text-ink-600">Total</span>
          <b class="titulo text-2xl text-ink-900">{{ reais(totalCarrinho) }}</b>
        </div>
      </div>
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" @click="voltarDaLeitura">{{ soBalanca ? 'Voltar' : 'Voltar ao pedido' }}</button>
    </section>

    <!-- VENDA SEM CARTÃO: recebe na hora (20/12/2026) -->
    <section v-else-if="tela === 'semCartao' && vendaSemCartao" class="space-y-3" data-parte="venda-sem-cartao">
      <div class="card px-4 py-3">
        <p class="titulo text-xl font-bold">Venda avulsa</p>
        <p class="text-sm text-ink-600">{{ resumoCarrinho() }}</p>
      </div>
      <div v-if="!vendaSemCartao.idadeOk" class="card space-y-3 p-4" data-parte="confirmar-idade">
        <p class="faixa-aviso">Tem bebida alcoólica no pedido. Sem pulseira o sistema não sabe a idade: confira você.</p>
        <button type="button" data-acao="idade-ok" class="btn-primario min-h-[64px] w-full text-lg" @click="vendaSemCartao.idadeOk = true">O cliente tem 18 anos ou mais</button>
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" @click="voltarDaLeitura">Voltar ao pedido</button>
      </div>
      <ComandaPixQr v-else-if="pixQr" :pedido="pixQr" :valor-cents="totalCarrinho"
                    @pago="pixCaiu" @manual="pixSemQr" @voltar="pixQr = null" />
      <ComandaPagamento v-else :contas="contaSemCartao" inicio="junto" pix-com-qr @pix-qr="pixQr = pedidoSemCartao()"
                        :pagar-com="pagarSemCartao" @pago="vendaPaga" @voltar="tela = 'ler'" />
    </section>

    <!-- VENDIDO (sem cartão) -->
    <section v-else-if="tela === 'vendido' && vendido" class="space-y-4" data-parte="vendido">
      <div class="card p-8 text-center">
        <div class="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
          <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
        </div>
        <p class="titulo mt-3 text-3xl font-bold">Venda paga</p>
        <p v-if="vendido.trocoCents" class="titulo mt-2 text-4xl font-bold text-acao">Troco: {{ reais(vendido.trocoCents) }}</p>
        <p class="mt-2 text-lg"><b>{{ reais(vendido.totalCents) }}</b> · {{ vendido.resumo }}</p>
        <p class="text-sm text-ink-600">Venda avulsa registrada<span v-if="vendido.numero"> · conta nº {{ vendido.numero }}</span></p>
      </div>
      <button v-if="temImpressora" type="button" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimirVenda">{{ imprimindo ? 'Imprimindo…' : 'Imprimir comprovante' }}</button>
      <button v-if="soBalanca" type="button" class="btn-primario min-h-[72px] w-full text-xl" data-acao="proximo-prato" @click="proximoDaBalanca">Próximo prato</button>
      <div v-else class="grid gap-3 sm:grid-cols-2">
        <button type="button" class="btn-primario min-h-[72px] text-xl" @click="novoPedido">+ Novo pedido</button>
        <button type="button" class="btn-secundario min-h-[72px] text-lg" @click="voltarInicio">Início</button>
      </div>
    </section>

    <!-- CONFIRMAR -->
    <section v-else-if="tela === 'confirmar' && lida" class="space-y-4">
      <div class="card p-6 text-center">
        <p class="text-sm font-semibold text-ink-600">Confira com o cliente — é esta pessoa?</p>
        <p class="titulo mt-1 text-4xl font-bold" data-parte="nome-confirmar">{{ clienteNome.trim() || lida.conta?.nome }}</p>
        <p v-if="lida.conta && clienteNome.trim() && lida.conta.nome.toLowerCase() !== clienteNome.trim().toLowerCase()" class="faixa-aviso mt-2">
          Esta pulseira já está na conta de <b>{{ lida.conta.nome }}</b>. O pedido vai para essa conta.
        </p>
        <p v-if="grupoDe(lida)" class="text-lg text-ink-700">grupo de <b>{{ grupoDe(lida) }}</b></p>
        <p v-if="lida.conta" class="mt-1 text-sm text-ink-600">Pulseira {{ lida.uid }} · conta nº {{ lida.conta.numero }}</p>
        <p v-else class="mt-2 selo-ok">Pulseira {{ lida.uid }} · a conta abre junto com este pedido</p>
      </div>
      <div class="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <!-- o pedido -->
        <div class="card overflow-hidden">
          <div class="flex flex-wrap items-baseline justify-between gap-2 border-b border-linha px-5 py-3">
            <p class="titulo-bloco">Resumo do pedido</p>
            <p class="text-sm text-ink-600">{{ pontoAtual?.nome ?? 'Sem local' }} · {{ dataHora(new Date().toISOString()) }} · {{ estado?.eu.nome }}</p>
          </div>
          <!-- tela estreita (maquininha, 360 px): lista em vez de tabela, que espremia o nome do produto -->
          <ul class="divide-y divide-linha sm:hidden" data-parte="resumo-lista">
            <li v-for="c in carrinho" :key="c.chave" class="flex items-start justify-between gap-3 px-4 py-2.5">
              <span class="min-w-0">
                <span class="block font-semibold leading-snug">{{ c.quantidade }}× {{ c.nome }}</span>
                <span v-if="c.pesoGramas" class="block text-xs text-ink-600">{{ (c.pesoGramas / 1000).toFixed(3).replace('.', ',') }} kg</span>
                <span v-else-if="c.quantidade > 1" class="block text-xs text-ink-600">{{ reais(c.precoCents) }} cada</span>
              </span>
              <b class="shrink-0 tabular-nums">{{ reais(c.precoCents * c.quantidade) }}</b>
            </li>
          </ul>
          <table class="hidden w-full text-sm sm:table">
            <thead class="bg-fundo-cinza text-left text-xs uppercase tracking-wide text-ink-600">
              <tr><th class="px-5 py-2">Produto</th><th class="text-right">Qtd.</th><th class="text-right">Preço un.</th><th class="px-5 text-right">Subtotal</th></tr>
            </thead>
            <tbody class="divide-y divide-linha">
              <tr v-for="c in carrinho" :key="c.chave" class="text-base">
                <td class="px-5 py-2.5 font-semibold">{{ c.nome }}</td>
                <td class="text-right tabular-nums">{{ c.quantidade }}</td>
                <td class="text-right tabular-nums text-ink-600">{{ reais(c.precoCents) }}</td>
                <td class="px-5 text-right font-semibold tabular-nums">{{ reais(c.precoCents * c.quantidade) }}</td>
              </tr>
            </tbody>
          </table>
          <div class="space-y-1 border-t border-linha px-5 py-3 text-sm">
            <p><span class="text-ink-600">Para:</span> <b>{{ lida.conta?.nome }}</b><span v-if="mesa"> · {{ mesaTexto }}</span></p>
            <p v-if="observacao"><span class="text-ink-600">Observação:</span> {{ observacao }}</p>
          </div>
          <p class="flex items-baseline justify-between gap-3 border-t border-linha bg-fundo-cinza px-5 py-3">
            <span class="min-w-0 font-semibold">Total deste pedido <span class="block font-normal text-ink-600 sm:inline">({{ qtdCarrinho }} item(ns))</span></span>
            <b class="titulo shrink-0 whitespace-nowrap text-2xl">{{ reais(totalCarrinho) }}</b>
          </p>
        </div>

        <!-- a conta -->
        <div class="card p-5">
          <p class="titulo-bloco">{{ lida.conta ? `Conta nº ${lida.conta.numero}` : 'Conta nova' }}</p>
          <p class="text-sm text-ink-600">
            {{ lida.conta ? lida.conta.nome : clienteNome }} · pulseira {{ lida.uid }}
            <span v-if="lida.conta?.abertaEm" class="block">aberta em {{ dataHora(lida.conta.abertaEm) }}</span>
          </p>
          <dl class="mt-4 space-y-2 text-sm">
            <div class="flex justify-between"><dt class="text-ink-600">Consumido até agora</dt><dd class="tabular-nums">{{ reais(lida.conta?.totalCents ?? 0) }}</dd></div>
            <div class="flex justify-between"><dt class="text-ink-600">+ Este pedido</dt><dd class="tabular-nums">{{ reais(totalCarrinho) }}</dd></div>
            <div class="flex justify-between border-t border-linha pt-2 font-semibold"><dt>Total consumido</dt><dd class="tabular-nums">{{ reais((lida.conta?.totalCents ?? 0) + totalCarrinho) }}</dd></div>
            <div v-if="lida.conta?.pagoCents" class="flex justify-between text-ok"><dt>− Já pago</dt><dd class="tabular-nums">{{ reais(lida.conta.pagoCents) }}</dd></div>
            <div class="flex items-baseline justify-between border-t border-linha pt-2"><dt class="font-semibold">A pagar na saída</dt>
              <dd class="titulo text-xl font-bold text-acao tabular-nums">{{ reais(Math.max(0, (lida.conta?.totalCents ?? 0) + totalCarrinho - (lida.conta?.pagoCents ?? 0))) }}</dd></div>
          </dl>
          <p class="mt-3 text-xs text-ink-600">O cliente paga tudo no fim, ao fechar a conta.</p>
        </div>
      </div>
      <p v-for="a in avisosConfirmar" :key="a" class="faixa-aviso">{{ a }}</p>
      <p v-if="!online || lida.daCopia" class="faixa-aviso">Sem internet: o pedido fica guardado no tablet e sobe sozinho.</p>
      <div v-if="precisaPin" class="card space-y-2 p-4">
        <p class="faixa-erro">{{ precisaPin }}</p>
        <p class="text-sm text-ink-700">Só o gerente libera isto: peça para ele lançar este pedido no tablet dele.</p>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[72px] text-lg" @click="tela = 'cardapio'">Voltar ao pedido</button>
        <button type="button" data-acao="confirmar" class="btn-primario min-h-[72px] text-xl" :disabled="enviando || (!!precisaPin && estado?.eu.nivel !== 'gerente')" @click="confirmar">
          {{ enviando ? 'Lançando…' : 'Confirmar pedido' }}
        </button>
      </div>
    </section>

    <!-- FEITO -->
    <section v-else-if="tela === 'feito' && feito" class="space-y-4">
      <div class="card p-8 text-center">
        <div class="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
          <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
        </div>
        <p class="titulo mt-3 text-3xl font-bold">{{ feito.naFila ? 'Pedido guardado' : 'Pedido lançado' }}</p>
        <p class="mt-1 text-lg">{{ reais(feito.valorCents) }} para <b>{{ clienteNome.trim() || feito.nome }}</b></p>
        <p v-if="clienteNome.trim() && feito.nome.toLowerCase() !== clienteNome.trim().toLowerCase()" class="text-ink-700">na conta de {{ feito.nome }}</p>
        <p class="text-ink-700">{{ feito.resumo }}</p>
        <p v-if="feito.totalCents" class="mt-1 text-ink-600">Total da conta agora: <b>{{ reais(feito.totalCents) }}</b></p>
        <p class="text-sm text-ink-600">{{ feito.em.toLocaleString('pt-BR', { timeZone: 'America/Bahia' }) }}</p>
        <p v-if="feito.naFila" class="faixa-aviso mt-3">Sem internet: sobe sozinho quando a internet voltar.</p>
      </div>

      <!-- corrigir na hora: só dentro do prazo, e pedindo confirmação -->
      <div v-if="segundosParaDesfazer > 0" class="card flex flex-wrap items-center justify-between gap-3 p-4" data-parte="cancelar-pedido">
        <template v-if="!cancelando">
          <div>
            <p class="font-semibold">Lançou errado?</p>
            <p class="text-sm text-ink-600">Você pode cancelar este pedido por mais
              <b class="tabular-nums">{{ Math.floor(segundosParaDesfazer / 60) }}:{{ String(segundosParaDesfazer % 60).padStart(2, '0') }}</b>. Depois disso, só o caixa.</p>
          </div>
          <button type="button" data-acao="cancelar-pedido" class="btn-secundario min-h-[48px]" @click="cancelando = true">Cancelar este pedido</button>
        </template>
        <template v-else>
          <p class="flex-1 font-semibold">Cancelar {{ feito.resumo }} ({{ reais(feito.valorCents) }}) da conta de {{ feito.nome }}?</p>
          <div class="flex gap-2">
            <button type="button" class="btn-secundario min-h-[48px]" @click="cancelando = false">Não</button>
            <button type="button" data-acao="confirmar-cancelamento" class="btn-erro min-h-[48px]" @click="desfazer">Sim, cancelar</button>
          </div>
        </template>
      </div>

      <button v-if="soBalanca" type="button" class="btn-primario min-h-[72px] w-full text-xl" data-acao="proximo-prato" @click="proximoDaBalanca">
        Próximo prato<span v-if="!cancelando" class="ml-2 text-sm font-normal opacity-80">(volta sozinho)</span>
      </button>
      <div v-else class="grid gap-3 sm:grid-cols-2">
        <button type="button" class="btn-primario min-h-[72px] text-xl" @click="novoPedido">+ Novo pedido</button>
        <button type="button" class="btn-secundario min-h-[72px] text-lg" @click="voltarInicio">Início</button>
      </div>
    </section>

    <!-- CANCELADO -->
    <section v-else-if="tela === 'cancelado' && cancelado" class="space-y-4">
      <div class="card p-8 text-center">
        <p class="titulo text-3xl font-bold">Pedido cancelado</p>
        <p class="mt-1 text-lg">{{ cancelado.resumo }} ({{ reais(cancelado.valorCents) }}) saiu da conta de <b>{{ cancelado.nome }}</b>.</p>
        <p class="text-sm text-ink-600">Fica registrado no histórico da conta, com o seu nome e a hora.</p>
      </div>
      <button v-if="soBalanca" type="button" class="btn-primario min-h-[72px] w-full text-xl" data-acao="proximo-prato" @click="proximoDaBalanca">
        Próximo prato<span v-if="!cancelando" class="ml-2 text-sm font-normal opacity-80">(volta sozinho)</span>
      </button>
      <div v-else class="grid gap-3 sm:grid-cols-2">
        <button type="button" class="btn-primario min-h-[72px] text-xl" @click="novoPedido">+ Novo pedido</button>
        <button type="button" class="btn-secundario min-h-[72px] text-lg" @click="voltarInicio">Início</button>
      </div>
    </section>

    <!-- VER CONTA -->
    <section v-else-if="tela === 'conta' && lida?.conta" class="space-y-4">
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario" @click="tela = 'menu'">← Voltar</button>
      <ComandaConta :id="lida.conta.id" :itens-do-cardapio="estado?.itens" @fechar="(c, g) => irFechar(c, g)" />
    </section>

    <!-- ABRIR CONTA -->
    <section v-else-if="tela === 'abrir' && lida">
      <ComandaAbrirConta :uid="lida.uid" :nome-inicial="clienteNome" :ponto-id="pontoId || null" :limite-padrao-cents="estado?.config.limitePadraoCents ?? 0"
                         :gerente="estado?.eu.nivel === 'gerente'" @aberta="contaAberta" @voltar="tela = carrinho.length ? 'ler' : 'menu'" />
    </section>

    <!-- FECHAR -->
    <section v-else-if="tela === 'fechar'" class="space-y-4">
      <div v-if="grupoParaJuntar.length" class="faixa-aviso flex flex-wrap items-center justify-between gap-2">
        <span>O grupo tem mais {{ grupoParaJuntar.length }} conta(s) aberta(s): {{ grupoParaJuntar.map((g) => g.nome).join(', ') }}.</span>
        <button type="button" class="btn-secundario" @click="pagarGrupoJunto">Pagar tudo junto</button>
      </div>
      <div v-if="aPagar.length === 1 && aPagar[0].faltaCents <= 0" class="card space-y-3 p-6 text-center">
        <p class="titulo text-2xl font-bold">Nada a pagar</p>
        <button type="button" class="btn-primario min-h-[56px] w-full" @click="fecharSemValor">Fechar conta e liberar pulseira</button>
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario w-full" @click="tela = 'menu'">Voltar</button>
      </div>
      <ComandaPagamento v-else :contas="aPagar" @pago="pago" @voltar="tela = 'menu'" />
    </section>

    <!-- PAGO -->
    <section v-else-if="tela === 'pago'" class="space-y-4">
      <div class="card p-8 text-center">
        <p class="titulo text-3xl font-bold text-ok">Conta paga ✓</p>
        <div v-if="troco" class="mt-3 rounded-xl bg-success-100 px-4 py-4" data-parte="devolva-troco">
          <p class="text-lg font-semibold">Devolva de troco</p>
          <p class="titulo whitespace-nowrap font-bold text-ok tabular-nums" :class="troco >= 10000 ? 'text-3xl' : 'text-5xl'">{{ reais(troco) }}</p>
        </div>
        <p class="mt-2 text-lg">Pulseira liberada — pode recolher e usar em outro cliente.</p>
      </div>
      <button type="button" class="btn-primario min-h-[72px] w-full text-xl" @click="voltarInicio">Início</button>
    </section>

    <!-- BALANÇA: pesou o prato → vai querer mais alguma coisa? (20/12/2026; dono: não só bebida, qualquer item) -->
    <div v-if="perguntaBebida && pratosDaBalanca.length" class="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4" data-parte="bebida-pergunta">
      <!-- 21/12/2026 (dono: "complicado de entender"): a pergunta vem primeiro; os pratos em lista com o
           ícone da balança (o "1" redondo parecia quantidade); as duas opções de "sim" lado a lado; e o
           botão forte é o de terminar, encostar a pulseira. -->
      <div class="max-h-full w-full space-y-4 overflow-y-auto rounded-t-card bg-white p-4 shadow-lg sm:max-w-sm sm:rounded-card">
        <p class="titulo pt-1 text-center text-2xl font-bold leading-tight">Vai querer mais alguma coisa?</p>

        <div class="overflow-hidden rounded-card ring-1 ring-linha" data-parte="pratos">
          <ul class="max-h-[30vh] divide-y divide-linha overflow-y-auto">
            <li v-for="(c, n) in pratosDaBalanca" :key="c.chave" class="flex items-center gap-2.5 px-3 py-2">
              <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
                <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE_BALANCA" /></svg>
              </span>
              <p class="min-w-0 flex-1 text-sm font-semibold leading-tight text-ink-800">{{ c.nome }}</p>
              <b class="shrink-0 text-base text-ink-900 valor-inteiro">{{ reais(c.precoCents) }}</b>
              <button type="button" class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-500 ring-1 ring-inset ring-linha active:bg-erro-claro active:text-erro" :aria-label="`Tirar o prato ${n + 1}`" data-acao="tirar-prato" @click="tirarPrato(c.chave)">
                <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12" /></svg>
              </button>
            </li>
          </ul>
          <p v-if="pratosDaBalanca.length > 1" class="flex items-baseline justify-between border-t border-linha bg-ink-50 px-3 py-2">
            <span class="text-sm font-semibold text-ink-600">Total dos {{ pratosDaBalanca.length }} pratos</span>
            <b class="titulo text-xl text-acao valor-inteiro" data-parte="total-pratos">{{ reais(totalDosPratos) }}</b>
          </p>
        </div>

        <div class="grid grid-cols-2 gap-2.5">
          <button type="button" class="flex min-h-[104px] flex-col items-center justify-center gap-2 rounded-card bg-white px-2 py-3 text-center ring-1 ring-inset ring-linha transition active:scale-[0.98] active:bg-acao-fraco" data-acao="adicionar-item" @click="querBebida">
            <span class="flex h-11 w-11 items-center justify-center rounded-full bg-acao-claro text-acao">
              <svg viewBox="0 0 24 24" class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
            </span>
            <span class="text-[15px] font-bold leading-tight text-ink-900">Bebida ou<br>outro item</span>
          </button>
          <button type="button" class="flex min-h-[104px] flex-col items-center justify-center gap-2 rounded-card bg-white px-2 py-3 text-center ring-1 ring-inset ring-linha transition active:scale-[0.98] active:bg-acao-fraco" data-acao="outro-prato" @click="pesarOutroPrato">
            <span class="flex h-11 w-11 items-center justify-center rounded-full bg-acao-claro text-acao">
              <svg viewBox="0 0 24 24" class="h-6 w-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE_BALANCA" /></svg>
            </span>
            <span class="text-[15px] font-bold leading-tight text-ink-900">Pesar outro<br>prato</span>
          </button>
        </div>

        <button type="button" class="btn-primario flex min-h-[68px] w-full flex-col items-center justify-center gap-0.5 text-lg" data-acao="so-prato" @click="soOPrato">
          <span class="font-bold">Não, encostar a pulseira</span>
          <span class="text-sm font-semibold opacity-90">Total <span class="valor-inteiro">{{ reais(totalDosPratos) }}</span></span>
        </button>
      </div>
    </div>

    <!-- PESO: item vendido ao quilo (17/12/2026). 20/12 (dono: "ficou ruim, enquadramento"): tela cheia
         na maquininha (antes era janela por cima da lista, apertada), com a tara do prato descontada. -->
    <div v-if="pesando" class="fixed inset-0 z-50 flex justify-center bg-black/50 sm:items-center sm:p-4" data-parte="peso" @click.self="fecharPeso">
      <div class="flex h-full w-full flex-col bg-ink-50 sm:h-auto sm:max-w-sm sm:overflow-hidden sm:rounded-card">
        <header class="flex items-center gap-2 border-b border-linha bg-white px-3 py-2">
          <button type="button" class="btn-secundario min-h-[44px] shrink-0 px-3" data-acao="peso-voltar" @click="voltarDoPeso">‹ {{ soBalanca ? 'Voltar' : 'Cancelar' }}</button>
          <FotoDoItem :item="pesando" :categoria="catDoItem(pesando.categoriaId ?? '')" :tamanho="30" class="h-12 w-12 shrink-0 rounded-card bg-ink-50" />
          <div class="min-w-0 flex-1">
            <p class="line-clamp-2 break-words font-bold leading-tight">{{ pesando.nome }}</p>
            <p class="text-xs text-ink-600"><span class="valor-inteiro">{{ reais(pesando.precoCents) }}</span> o kg</p>
          </div>
          <button v-if="soBalanca && itensPorPeso.length > 1" type="button" class="btn-secundario min-h-[44px] shrink-0 px-3" data-acao="peso-trocar" @click="trocarProdutoDoPeso">Trocar</button>
        </header>
        <div class="flex min-h-0 flex-1 flex-col gap-2 p-3">
          <div class="rounded-card bg-white px-4 py-3 ring-1 ring-linha" data-parte="peso-visor">
            <div class="flex items-baseline justify-between gap-2">
              <span class="text-xs font-semibold uppercase tracking-wide text-ink-600">Peso na balança</span>
              <span class="titulo text-3xl font-bold tabular-nums" data-parte="peso-kg">{{ kgSoNumero(pesoBruto) }}<span class="ml-1 text-base font-semibold text-ink-600">kg</span></span>
            </div>
            <p v-if="taraDoPeso" class="mt-0.5 text-right text-sm text-ink-600 tabular-nums" data-parte="peso-tara">
              − prato {{ kgSoNumero(taraDoPeso) }} = <b class="text-ink-900">{{ pesoEmKg(pesoGramas) }}</b></p>
            <div class="mt-2 flex items-baseline justify-between gap-2 border-t border-linha pt-2">
              <span class="text-sm font-semibold text-ink-600">Valor</span>
              <span class="titulo text-3xl font-bold text-acao tabular-nums valor-inteiro" data-parte="peso-valor">{{ reais(valorDoPeso) }}</span>
            </div>
          </div>
          <p v-if="pesoMenorQueOPrato" class="faixa-erro text-sm">O peso digitado é menor que o do prato ({{ pesoEmKg(taraDoPeso) }}). Confira a balança.</p>
          <p v-else class="text-center text-xs text-ink-600">Digite o número da balança: 4-5-2 = 0,452 kg</p>
          <div class="grid min-h-0 flex-1 grid-cols-3 grid-rows-4 gap-2">
            <button v-for="t in ['1','2','3','4','5','6','7','8','9']" :key="t" type="button"
                    class="btn-secundario h-full min-h-[48px] text-2xl font-bold" @click="teclaPeso(t)">{{ t }}</button>
            <button type="button" class="btn-secundario h-full min-h-[48px] text-sm font-semibold" @click="teclaPeso('limpar')">Limpar</button>
            <button type="button" class="btn-secundario h-full min-h-[48px] text-2xl font-bold" @click="teclaPeso('0')">0</button>
            <button type="button" class="btn-secundario h-full min-h-[48px] text-2xl font-bold" aria-label="Apagar" @click="teclaPeso('apagar')">⌫</button>
          </div>
        </div>
        <footer class="border-t border-linha bg-white p-3">
          <button type="button" class="btn-primario min-h-[56px] w-full text-lg" :disabled="pesoGramas <= 0" data-acao="peso-ok" @click="confirmarPeso">
            {{ soBalanca ? 'Continuar' : 'Adicionar' }}<template v-if="pesoGramas > 0"> · <span class="valor-inteiro">{{ reais(valorDoPeso) }}</span></template>
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>
