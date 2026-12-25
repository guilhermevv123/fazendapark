<script setup lang="ts">
/**
 * O app do tablet das Comandas (055): login e as telas do funcionário (Atender, Pagar e as
 * contas de hoje). Substitui a página `/comanda/<link>` do navegador, que saiu.
 *
 * Sem login (062, 15/12/2026): a maquininha se pareia com o código que mostra na tela, e o
 * gerente escolhe a função dela no painel (Comandas → Configurações → Equipe e regras →
 * Maquininhas). O porteiro (`server/middleware/04.comandas.ts`) reconhece pelo segredo dela.
 *
 * As telas são as mesmas do site (`~/components/comanda/*`), com `noAppDoTablet` ligado.
 */
import { aparelho, chamar, conferirLocalAutomatico, sincronizar, ehFaltaDeRede, esquecerLocalAutomatico, estado, estadoGuardado, faixaLarga, guardarSegredoDaMaquininha, mensagemDoErro, noAppDoTablet, online, pendentes, segredoDaMaquininha } from '~/composables/comandaOffline'
import { irAoTopo } from '~/composables/topo'
import ComandaSituacao from '~/components/comanda/Situacao.vue'
import ComandaAtender from '~/components/comanda/Atender.vue'
import ComandaPagar from '~/components/comanda/Pagar.vue'
import ComandaHoje from '~/components/comanda/Hoje.vue'
import ComandaDevolver from '~/components/comanda/Devolver.vue'
import ComandaEntrada from '~/components/comanda/Entrada.vue'
import LogoMarca from '~/components/LogoMarca.vue'
import OndasMarca from '~/components/OndasMarca.vue'
import Historico from './Historico.vue'
import AjustarLimite from './AjustarLimite.vue'
import LerCartao from './LerCartao.vue'
import SegundaVia from './SegundaVia.vue'
import Ajustes from './Ajustes.vue'
import { nfc } from './nfc'
import { apkNovo, apkSeAtualiza, conferirAgora, erroApk, instalandoApk, instalarApkNovo, ligarAtualizacao, versaoDasTelas, versaoDoApk } from './atualizacao'
import { bip } from '~/composables/comandaLeitor'
import { fotoDoItem } from '~/composables/comandaFotos'

noAppDoTablet.value = true
const route = useRoute()
const router = useRouter()

/* ------------------------------------------------------------------ maquininha sem login (062) */
/*
 * Sem tela de entrar (pedido do dono, 15/12/2026: "é maquininha, não precisa ter login"). Na
 * primeira vez o app se cadastra sozinho e mostra um código de 6 números; o gerente digita esse
 * código no painel (Comandas → Configurações → Equipe e regras → Maquininhas), dá o nome e a
 * função, e a maquininha entra sozinha em segundos. Daí em diante abre direto, para sempre.
 * Desligada no painel, volta a mostrar um código novo.
 */
/**
 * Marca de "esta maquininha já atendia" (01/12). Abrindo o app SEM internet não dá pra perguntar
 * ao servidor; com esta marca e a cópia guardada ela entra direto e atende pela cópia (os pedidos
 * vão pra fila). Sai quando o servidor recusar a maquininha.
 */
const CHAVE_DENTRO = 'cp_comanda_dentro'
function marcarDentro(sim: boolean) {
  try { sim ? localStorage.setItem(CHAVE_DENTRO, '1') : localStorage.removeItem(CHAVE_DENTRO) } catch { /* sem storage */ }
}
function estavaDentro() { try { return localStorage.getItem(CHAVE_DENTRO) === '1' } catch { return false } }

/** 'conferindo': abrindo o app; 'pareando': mostrando o código, esperando o gerente liberar */
const etapa = ref<'conferindo' | 'pareando' | 'dentro'>('conferindo')
const codigoDePareamento = ref('')
const erro = ref('')
const quem = ref('')
/** a chave do nível (abertura, balcao, atendente…): decide os botões do menu */
const nivelId = ref('')
let laco: ReturnType<typeof setTimeout> | undefined

const statusDe = (e: any) => Number(e?.statusCode ?? e?.status ?? e?.response?.status ?? 0)
const codigoDe = (e: any) => String(e?.data?.data?.codigo ?? '')

function entrar(eu: any) {
  quem.value = eu?.nome ?? ''
  nivelId.value = eu?.nivel ?? ''
  erro.value = ''
  codigoDePareamento.value = ''
  marcarDentro(true)
  etapa.value = 'dentro'
}

/** A maquininha se apresenta ao sistema e mostra o código que o gerente vai digitar. */
async function cadastrar() {
  clearTimeout(laco)
  try {
    const r = await chamar<{ segredo: string; codigo: string }>('/api/comandas/maquininha/cadastro', {
      method: 'POST', body: { aparelho: aparelho(), modelo: navigator.userAgent.match(/;\s*([^;)]+)\sBuild/)?.[1] ?? null },
    })
    guardarSegredoDaMaquininha(r.segredo)
    codigoDePareamento.value = r.codigo
    erro.value = ''
    etapa.value = 'pareando'
    laco = setTimeout(perguntarSeLiberou, 4000)
  } catch (e: any) {
    etapa.value = 'pareando'
    erro.value = ehFaltaDeRede(e)
      ? 'Sem internet. Ligue o Wi-Fi da maquininha; ela tenta de novo sozinha.'
      : mensagemDoErro(e, 'Não consegui preparar a maquininha agora. Ela tenta de novo sozinha.')
    laco = setTimeout(cadastrar, 8000)
  }
}

/** Enquanto mostra o código: pergunta de tempos em tempos se o gerente já liberou. */
async function perguntarSeLiberou() {
  clearTimeout(laco)
  try {
    const r = await chamar<any>('/api/comandas/maquininha')
    erro.value = ''
    if (r.liberada) return abrirComandas()
    codigoDePareamento.value = r.codigo
  } catch (e: any) {
    if (statusDe(e) === 401) { guardarSegredoDaMaquininha(null); return cadastrar() }
    erro.value = ehFaltaDeRede(e) ? 'Sem internet. Ligue o Wi-Fi da maquininha; ela tenta de novo sozinha.' : mensagemDoErro(e, 'Não consegui falar com o sistema. Tentando de novo…')
  }
  laco = setTimeout(perguntarSeLiberou, 4000)
}

/** Abre as comandas com o segredo desta maquininha (ou o cadastro, se ela ainda não tem). */
async function abrirComandas() {
  clearTimeout(laco)
  if (!segredoDaMaquininha()) return cadastrar()
  try {
    const e = await chamar<any>('/api/comandas/estado')
    entrar(e.eu)
  } catch (e: any) {
    const status = statusDe(e)
    // sem internet, já tendo atendido antes e com a cópia guardada: entra e atende pela cópia
    const copia = ehFaltaDeRede(e) && estavaDentro() ? estadoGuardado() : null
    if (copia) {
      estado.value = copia
      online.value = false
      entrar(copia.eu)
      return
    }
    if (status === 401) { marcarDentro(false); guardarSegredoDaMaquininha(null); return cadastrar() }
    if (status === 403 && codigoDe(e) === 'maquininha_aguardando') {
      marcarDentro(false)
      codigoDePareamento.value = String(e?.data?.data?.numero ?? '')
      erro.value = ''
      etapa.value = 'pareando'
      laco = setTimeout(perguntarSeLiberou, 4000)
      return
    }
    // comandas desligadas, falta de rede sem cópia…: mostra o motivo e tenta de novo
    etapa.value = 'pareando'
    erro.value = mensagemDoErro(e, 'Não consegui abrir as comandas agora. Veja a internet; a maquininha tenta de novo sozinha.')
    laco = setTimeout(abrirComandas, 8000)
  }
}

// o gerente mudou a função da maquininha no painel: o menu acompanha na próxima sincronia
watch(() => estado.value?.eu?.nivel, (n) => { if (n && etapa.value === 'dentro') nivelId.value = n })

/**
 * As fotos enviadas pelo painel vêm da internet (as prontas já estão dentro do app). Baixa todas
 * assim que o cardápio chega, ainda no Menu: quando o atendente abre a venda, já estão guardadas
 * (o servidor manda guardar para sempre, `cardapio-foto/[arquivo].get.ts`) e aparecem na hora (20/12/2026).
 */
const fotosJaPedidas = new Set<string>()
watch(() => estado.value?.itens, (itens) => {
  for (const i of itens ?? []) {
    const src = fotoDoItem(i)
    if (!src || !src.includes('/api/cardapio-foto/') || fotosJaPedidas.has(src)) continue
    fotosJaPedidas.add(src)
    const img = new Image()
    img.onerror = () => fotosJaPedidas.delete(src) // sem internet agora: tenta de novo na próxima atualização
    img.src = src
  }
}, { immediate: true })
// …e o nome que ele deu (ex.: "Bar 1") aparece no topo do menu, acompanhando se ele renomear
watch(() => estado.value?.eu?.nome, (n) => { if (n && etapa.value === 'dentro') quem.value = n })

/*
 * Sem botão "Sair" (pedido do dono, 15/12/2026). Se o servidor recusar a maquininha no meio do
 * turno (desligada no painel), ela volta sozinha a mostrar um código novo.
 */
function recusado() {
  marcarDentro(false)
  quem.value = ''
  abrirComandas()
}

/*
 * Botão de voltar do Android (15/12/2026): o MainActivity não fecha mais o app, manda o evento
 * "voltarAndroid". Ordem: janela aberta (ModalLateral fecha no Escape) → passo anterior dentro
 * da tela (quem tratar chama preventDefault no "comanda:voltar") → menu. No menu e no login fica.
 */
function voltarAndroid() {
  if (etapa.value !== 'dentro') return
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    return
  }
  // primeiro a tela de DENTRO (pagamento, QR do Pix), depois a de fora. São dois eventos porque, no
  // evento disparado direto na janela, o Chrome chama os ouvintes na ordem de chegada: a captura não
  // passa na frente, e a tela de fora voltava antes da de dentro (25/12/2026).
  const deDentro = new Event('comanda:voltar-dentro', { cancelable: true })
  window.dispatchEvent(deDentro)
  if (deDentro.defaultPrevented) return
  const passo = new Event('comanda:voltar', { cancelable: true })
  window.dispatchEvent(passo)
  if (passo.defaultPrevented) return
  if (aba.value !== 'menu') router.replace({ query: {} })
}

onMounted(() => {
  window.addEventListener('comanda:sair', recusado)
  window.addEventListener('voltarAndroid', voltarAndroid)
  abrirComandas()
  // telas novas sozinhas, à distância: só troca parada (menu ou código), com internet e fila vazia
  ligarAtualizacao(() => (etapa.value === 'pareando' || (etapa.value === 'dentro' && aba.value === 'menu'))
    && online.value && !pendentes.value && !document.hidden)
})
onBeforeUnmount(() => {
  clearTimeout(laco)
  window.removeEventListener('comanda:sair', recusado)
  window.removeEventListener('voltarAndroid', voltarAndroid)
})

/* ------------------------------------------------------------------ menu (15/12/2026) */
/*
 * O app abre num MENU de botões grandes (como o da Zig): cada maquininha só vê o que o nível
 * dela faz. Abertura de conta → Abrir conta + Histórico; Balcão → Lançar pedido + Histórico;
 * atendente, caixa e gerente → tudo. Toda tela tem "Menu" no topo pra voltar.
 */
type Opcao = { id: string; nome: string; resumo: string; icone: string }
const OPCOES: Record<string, Opcao> = {
  abrir: { id: 'abrir', nome: 'Abrir conta', resumo: 'Validar ingresso ou entregar cartão', icone: 'M12 5v14M5 12h14' },
  pedido: { id: 'pedido', nome: 'Lançar pedido', resumo: 'Cardápio e pulseira', icone: 'M4 6h16M4 12h16M4 18h10' },
  // Balança (19/12/2026, dono): separada do Lançar pedido. Ícone de balança de cozinha (prato em cima, base com visor; refeito 21/12)
  balanca: { id: 'balanca', nome: 'Balança', resumo: 'Pesar prato e lançar', icone: 'M4 6h16M5 6c0 2 3 3.5 7 3.5S19 8 19 6M12 9.5V12M4.5 12h15l1 9h-17zM9.5 16.5h5' },
  pagar: { id: 'pagar', nome: 'Receber', resumo: 'Fechar a conta do cliente', icone: 'M3 7h18v10H3zM7 12h.01M17 12h.01M12 12a2 2 0 100-.01' },
  devolver: { id: 'devolver', nome: 'Devolver item', resumo: 'Cliente devolve o que sobrou', icone: 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3' },
  hoje: { id: 'hoje', nome: 'Contas de hoje', resumo: 'Achar cliente, conta aberta', icone: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01' },
  // Ajustar limite (20/12/2026, dono): no menu de todas; encosta o cartão e muda o limite
  limite: { id: 'limite', nome: 'Ajustar limite', resumo: 'Aumentar ou diminuir o limite do cartão', icone: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6' },
  // Ler cartão (20/12/2026, dono): só consulta — quanto gastou, limite e o que foi lançado
  ler: { id: 'ler', nome: 'Ler cartão', resumo: 'Ver quanto o cliente já gastou', icone: 'M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4' },
  // Segunda via (25/12/2026, dono): perdeu o cartão → acha pelo CPF e passa a conta para um cartão novo
  segundavia: { id: 'segundavia', nome: 'Segunda via', resumo: 'Perdeu o cartão? Passe para um novo', icone: 'M3 6h13v9H3zM3 9.5h13M8 18h13V9' },
  historico: { id: 'historico', nome: 'Histórico', resumo: 'O que esta maquininha fez', icone: 'M12 8v4l3 2M3 12a9 9 0 109-9 9 9 0 00-7 3.3M3 4v4h4' },
  // Ajustes (21/12/2026, dono): engrenagem ao lado do Histórico — local, impressora, pulseira, internet, atualizar
  ajustes: { id: 'ajustes', nome: 'Ajustes', resumo: 'Impressora, pulseira e internet', icone: 'M12.22 2h-.44a2 2 0 00-2 2v.18a2 2 0 01-1 1.73l-.43.25a2 2 0 01-2 0l-.15-.08a2 2 0 00-2.73.73l-.22.38a2 2 0 00.73 2.73l.15.1a2 2 0 011 1.72v.51a2 2 0 01-1 1.74l-.15.09a2 2 0 00-.73 2.73l.22.38a2 2 0 002.73.73l.15-.08a2 2 0 012 0l.43.25a2 2 0 011 1.73V20a2 2 0 002 2h.44a2 2 0 002-2v-.18a2 2 0 011-1.73l.43-.25a2 2 0 012 0l.15.08a2 2 0 002.73-.73l.22-.39a2 2 0 00-.73-2.73l-.15-.08a2 2 0 01-1-1.74v-.5a2 2 0 011-1.74l.15-.09a2 2 0 00.73-2.73l-.22-.38a2 2 0 00-2.73-.73l-.15.08a2 2 0 01-2 0l-.43-.25a2 2 0 01-1-1.73V4a2 2 0 00-2-2zM15 12a3 3 0 11-6 0 3 3 0 016 0z' },
}
const opcoes = computed<Opcao[]>(() => {
  const ids = nivelId.value === 'abertura' ? ['abrir', 'ler', 'limite', 'historico', 'ajustes']
    : nivelId.value === 'balcao' ? ['pedido', 'balanca', 'ler', 'limite', 'historico', 'ajustes']
    // devolver (19/12/2026): só caixa e gerente — o atendente não tira item da conta
    // ordem do menu (21/12/2026, dono), em 2 colunas: Abrir conta | Receber, Lançar pedido | Balança,
    // Ler cartão | Devolver item, Contas de hoje | Ajustar limite, Histórico | Ajustes
    : nivelId.value === 'caixa' || nivelId.value === 'gerente' ? ['abrir', 'pagar', 'pedido', 'balanca', 'ler', 'devolver', 'hoje', 'limite', 'segundavia', 'historico', 'ajustes']
    : ['abrir', 'pagar', 'pedido', 'balanca', 'ler', 'hoje', 'limite', 'historico', 'ajustes']
  // a Balança só aparece se houver produto vendido ao quilo cadastrado
  const temPeso = (estado.value?.itens ?? []).some((i: any) => i.porPeso)
  return ids.filter((i) => i !== 'balanca' || temPeso).map((i) => OPCOES[i])
})
const aba = computed(() => opcoes.value.find((o) => o.id === route.query.aba)?.id ?? 'menu')
// cada tela abre no topo (21/12/2026): sem isto a tela nova herdava a rolagem do Menu
watch(aba, irAoTopo, { flush: 'post' }) // depois de desenhar a tela nova (24/12/2026: antes subia cedo demais)
/** o modo da tela de atender: abrir conta, só pedido (balcão) ou tudo (atendente pra cima) */
const modoAtender = computed(() => aba.value === 'abrir' ? 'abrir' : nivelId.value === 'balcao' ? 'pedido' : 'tudo')
const tituloDaAba = computed(() => OPCOES[aba.value]?.nome ?? '')
// o cabeçalho acompanha a largura da tela de baixo (o cardápio é largo), pra ficar alinhado
const coluna = computed(() => aba.value === 'pedido' && faixaLarga.value ? 'max-w-6xl' : 'max-w-4xl')
/*
 * Sem botão "Leitor" no topo (pedido do dono, 15/12/2026): a maquininha é interna e fixa numa
 * função. Só sobra o aviso vermelho quando o NFC do aparelho está desligado.
 */
const nfcDesligado = computed(() => nfc.existe.value && !nfc.ligado.value)
/*
 * O cartão do menu (15/12/2026, pedido do dono): antes mostrava "Portaria · Gerente" — o nome
 * e o nível de quem entrou, que em toda maquininha dava "Gerente" e não dizia nada. Agora diz
 * o que importa pra quem está com a maquininha na mão: ONDE ela atende, se está com internet e
 * quantos pedidos feitos sem internet ainda esperam pra subir.
 */
/*
 * 19/12/2026 (pedido do dono): tocar no cartão abre a lista dos locais de venda e troca ONDE esta
 * maquininha atende. É a mesma escolha da tela de atender (guardada em `dt_comanda_ponto`), então
 * ao entrar em Lançar pedido o local já vem certo. O cartão não faz mais nada além disso.
 */
const CHAVE_PONTO = 'dt_comanda_ponto'
function pontoGuardado() { try { return localStorage.getItem(CHAVE_PONTO) ?? '' } catch { return '' } }
const pontoId = ref(pontoGuardado())
// a tela de atender também troca o local: relê ao voltar pro menu
watch(() => route.query.aba, () => { pontoId.value = pontoGuardado() })
const pontos = computed(() => estado.value?.pontos ?? [])
// cadastraram mais locais: a escolha automática (de quando só havia um) cai e o Menu pede o local
watch(() => pontos.value.length, (n) => { if (conferirLocalAutomatico(n)) pontoId.value = '' }, { immediate: true })
const localAtual = computed(() => pontos.value.find((p) => p.id === pontoId.value)?.nome ?? '')
const escolhendoLocal = ref(false)
function abrirLocais() { pontoId.value = pontoGuardado(); escolhendoLocal.value = true }
function escolherLocal(id: string) {
  pontoId.value = id
  try { localStorage.setItem(CHAVE_PONTO, id) } catch { /* sem storage */ }
  esquecerLocalAutomatico()
  escolhendoLocal.value = false
  bip('ok')
}
function teclaDosLocais(e: KeyboardEvent) { if (e.key === 'Escape' && escolhendoLocal.value) escolhendoLocal.value = false }
onMounted(() => document.addEventListener('keydown', teclaDosLocais))
onBeforeUnmount(() => document.removeEventListener('keydown', teclaDosLocais))
/*
 * Puxar pra atualizar (20/12/2026, dono: "sempre que eu descer a tela, ela dá uma recarregada e vê
 * se está na versão mais atualizada"). No menu, arrastar o dedo pra baixo (com a tela no topo)
 * confere a versão na hora e recarrega o cardápio/locais. Tocar na linha da versão faz o mesmo.
 */
const PUXAR_PX = 110
const puxado = ref(0)
const atualizando = ref(false)
const avisoAtualizacao = ref('')
let inicioY: number | null = null
let tempoAvisoAtualizacao: ReturnType<typeof setTimeout> | undefined
function dedoDesceu(e: TouchEvent) { inicioY = window.scrollY <= 0 && !atualizando.value ? e.touches[0]!.clientY : null }
function dedoAndou(e: TouchEvent) {
  if (inicioY === null) return
  puxado.value = Math.max(0, Math.min(e.touches[0]!.clientY - inicioY, PUXAR_PX * 1.5))
}
function dedoSubiu() {
  const foi = puxado.value >= PUXAR_PX
  inicioY = null
  puxado.value = 0
  if (foi) procurarAtualizacao()
}
async function procurarAtualizacao() {
  if (atualizando.value) return
  atualizando.value = true
  avisoAtualizacao.value = ''
  clearTimeout(tempoAvisoAtualizacao)
  try {
    const [r] = await Promise.all([conferirAgora(), sincronizar().catch(() => null)])
    // só o resultado ('ok' ou 'erro'): a tela mostra ✓ ou ✕, sem frase (21/12/2026)
    avisoAtualizacao.value = r === 'erro' ? 'erro' : 'ok'
    bip(r === 'erro' ? 'erro' : 'ok')
  } finally {
    atualizando.value = false
    tempoAvisoAtualizacao = setTimeout(() => { avisoAtualizacao.value = '' }, 1500)
  }
}
const codigoDoAparelho = computed(() => aparelho().replace(/^tab-/, '').slice(0, 6).toUpperCase())
/* aviso rápido a cada pulseira lida pelo NFC (15/12/2026): quem encosta vê na hora que leu */
const avisoNfc = ref('')
const avisoNfcRuim = ref(false)
let tempoAviso: ReturnType<typeof setTimeout> | undefined
function mostrarAvisoNfc(texto: string, ruim: boolean, ms: number) {
  avisoNfc.value = texto
  avisoNfcRuim.value = ruim
  clearTimeout(tempoAviso)
  tempoAviso = setTimeout(() => { avisoNfc.value = '' }, ms)
}
watch(() => nfc.ultima.value, (u) => {
  if (!u) return
  console.info('[nfc] pulseira lida', u.hex, u.numero)
  mostrarAvisoNfc(`Pulseira lida: ${u.numero}`, false, 2500)
})
// cartão de banco ou celular encostado: não é pulseira, e a tela não muda (ver ehNumeroSorteado).
// 19/12/2026 (pedido do dono): SEM aviso e sem bip. O aviso vermelho aparecia sozinho com o celular
// de quem estava perto da maquininha (o Android do celular responde ao leitor) e assustava.
// O número sorteado continua ignorado em `nfc.ts`: só não se fala mais nada na tela.
</script>

<template>
  <div class="min-h-screen bg-fundo-cinza" style="padding-top: env(safe-area-inset-top)">
    <!-- PAREAMENTO: o mesmo desenho do /entrar do site (o roxo da logo de um lado, o código do outro) -->
    <div v-if="etapa !== 'dentro'" class="grid min-h-screen bg-white lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <aside class="relative isolate hidden overflow-hidden bg-grape-950 lg:block">
        <div aria-hidden="true"
             class="absolute -inset-[20%] -z-10 animate-drift bg-[radial-gradient(40%_34%_at_28%_32%,rgb(79_198_219/0.55),transparent_70%),radial-gradient(36%_30%_at_74%_66%,rgb(143_212_234/0.32),transparent_70%),radial-gradient(26%_22%_at_58%_18%,rgb(253_185_42/0.2),transparent_70%)] blur-2xl" />
        <div aria-hidden="true" class="absolute inset-0 -z-10 bg-[linear-gradient(180deg,transparent_35%,rgb(27_19_48/0.9)_100%)]" />
        <OndasMarca class="absolute inset-x-0 bottom-0 -z-10 h-64 w-full text-white/[0.08]" />
        <div class="flex h-full flex-col justify-between p-12 xl:p-16">
          <LogoMarca clara class="h-14 self-start" />
          <div>
            <p class="titulo text-[46px] font-semibold leading-[1.02] tracking-[-0.03em] text-white xl:text-[56px]">
              Encostou a pulseira,<br>
              <span class="text-pool-300">está na conta.</span>
            </p>
            <p class="mt-6 max-w-md text-[15px] leading-7 text-white/70">
              Comandas do Conquista Park: abrir conta, lançar pedido e fechar a conta do cliente, tudo pela pulseira.
            </p>
          </div>
          <p class="text-[13px] text-white/55">Acesso restrito à equipe.</p>
        </div>
      </aside>

      <main class="flex min-h-screen flex-col px-5 py-6 sm:px-10" style="padding-top: max(1.5rem, env(safe-area-inset-top))">
        <LogoMarca class="h-10 self-start lg:hidden" />
        <div class="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">
      <div v-if="etapa === 'conferindo'" class="py-10 text-center text-ink-600">Abrindo…</div>

      <section v-else class="grid animate-rise-in gap-5 text-center" data-tela="pareamento">
        <div>
          <h1 class="titulo text-[28px] font-semibold tracking-[-0.02em] text-ink-900">Liberar esta maquininha</h1>
          <p class="mt-2 text-[15px] leading-6 text-ink-600">
            No painel, abra <b>Comandas → Configurações → Equipe e regras</b> e, no quadro <b>Maquininhas</b>, digite o código:
          </p>
        </div>
        <p v-if="codigoDePareamento" class="titulo rounded-lg border-2 border-acao bg-acao-claro py-5 text-[52px] font-bold tracking-[0.18em] text-ink-900" data-parte="codigo">
          {{ codigoDePareamento.slice(0, 3) }} {{ codigoDePareamento.slice(3) }}
        </p>
        <p v-if="erro" class="faixa-erro text-left" role="alert">{{ erro }}</p>
        <p v-else class="text-[14px] text-ink-600">Assim que o gerente liberar, ela abre sozinha. Não precisa de login.</p>
        <p class="text-xs text-ink-600" data-parte="versao"><template v-if="versaoDoApk">App {{ versaoDoApk }} · </template>Versão {{ versaoDasTelas || 'de fábrica' }}</p>
      </section>
        </div>
      </main>
    </div>

    <!-- COMANDAS -->
    <template v-else>
      <header class="sticky top-0 z-30 border-b border-linha bg-white/95 backdrop-blur">
        <div class="mx-auto flex min-h-[60px] items-center justify-between gap-2 px-4 py-2" :class="coluna">
          <div class="flex min-w-0 items-center gap-2">
            <!-- "Voltar" (21/12/2026, dono): volta UM passo, igual ao botão de voltar do Android; só no
                 primeiro passo da tela chega ao Menu. Antes era "Menu" e jogava fora o que estava no meio. -->
            <button v-if="aba !== 'menu'" type="button" data-acao="voltar" @click="voltarAndroid"
                    class="btn-secundario flex min-h-[44px] shrink-0 items-center gap-1 px-3 text-sm">
              <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
              Voltar
            </button>
            <LogoMarca v-else class="h-7 shrink-0" />
            <span class="truncate text-base font-semibold text-ink-900">{{ aba === 'menu' ? 'Comandas' : tituloDaAba }}</span>
          </div>
          <span v-if="nfcDesligado" class="shrink-0 rounded-md border border-danger-600 px-2 py-1 text-sm font-semibold text-danger-600">NFC desligado</span>
        </div>
      </header>

      <div v-if="avisoNfc" class="fixed inset-x-4 top-16 z-40 mx-auto max-w-md rounded-md px-4 py-2 text-center text-base font-semibold text-white shadow"
        :class="avisoNfcRuim ? 'bg-danger-600' : 'bg-ink-900'" data-aviso="nfc">{{ avisoNfc }}</div>
      <main class="mx-auto px-4 py-4 sm:px-5 sm:py-6" :class="coluna">
        <ComandaSituacao discreta>
          <!-- MENU -->
          <section v-if="aba === 'menu'" class="space-y-5" data-tela="menu"
                   @touchstart.passive="dedoDesceu" @touchmove.passive="dedoAndou" @touchend="dedoSubiu" @touchcancel="dedoSubiu">
            <!-- puxar pra atualizar -->
            <div v-if="puxado || atualizando || avisoAtualizacao" class="flex items-center justify-center gap-2 overflow-hidden text-sm font-semibold text-acao transition-[height]"
                 :style="{ height: (puxado ? Math.max(puxado / 1.5, 44) : 44) + 'px' }" data-parte="puxar-atualizar">
              <!-- só o ícone (21/12/2026, dono: "não precisa da frase grande"): gira enquanto confere; no fim,
                   ✓ (em dia ou versão nova entrando) ou ✕ (sem internet) por um instante -->
              <span class="flex h-9 w-9 items-center justify-center rounded-full bg-white shadow-card ring-1 ring-linha"
                    :class="avisoAtualizacao === 'erro' ? 'text-erro' : 'text-acao'" :aria-label="atualizando ? 'Procurando atualização' : 'Atualização conferida'">
                <svg v-if="puxado || atualizando || !avisoAtualizacao" viewBox="0 0 24 24" class="h-5 w-5" :class="atualizando ? 'animate-spin' : ''" :style="puxado ? { transform: `rotate(${puxado * 2}deg)` } : undefined" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 11-3-6.7M21 4v5h-5" /></svg>
                <svg v-else viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path :d="avisoAtualizacao === 'erro' ? 'M18 6L6 18M6 6l12 12' : 'M5 12l5 5L20 7'" /></svg>
              </span>
            </div>
            <!-- texto à esquerda, "Com internet" à direita no meio da altura do cartão (24/12/2026, dono:
                 o selo ficava preso lá em cima e parecia torto) -->
            <button type="button" class="card flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition active:scale-[0.99] active:bg-acao-claro"
                    data-parte="maquininha" data-acao="trocar-local" @click="abrirLocais">
              <span class="min-w-0">
                <span class="block truncate text-xs font-bold uppercase tracking-wider text-ink-600">{{ quem || `Maquininha ${codigoDoAparelho}` }}</span>
                <!-- nome grande de local: no máximo 2 linhas (auditoria 19/12/2026) -->
                <span class="titulo mt-0.5 flex items-center gap-1.5 text-lg font-semibold leading-snug" :class="localAtual ? 'text-ink-900' : 'text-acao'">
                  <span class="line-clamp-2 min-w-0 break-words">{{ localAtual || 'Escolher o local' }}</span>
                  <svg viewBox="0 0 24 24" class="h-5 w-5 shrink-0 text-ink-600" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6" /></svg>
                </span>
                <span class="mt-0.5 block text-xs text-ink-600">Toque para trocar o local de venda</span>
              </span>
              <span class="flex shrink-0 flex-col items-end gap-1">
                <span :class="online ? 'selo-ok' : 'selo-erro'">{{ online ? 'Com internet' : 'Sem internet' }}</span>
                <!-- o "resposta em x s" saiu daqui (21/12/2026, dono): fica só em Ajustes -->
                <span v-if="pendentes" class="text-xs font-semibold text-alerta">{{ pendentes }} {{ pendentes === 1 ? 'pedido' : 'pedidos' }} para enviar</span>
              </span>
            </button>

            <!-- APK novo publicado: do 1.21 em diante baixa pelo Wi-Fi e abre o instalador (um toque) -->
            <div v-if="apkNovo" class="faixa-aviso grid gap-2 text-center" data-parte="apk-novo">
              <template v-if="apkSeAtualiza">
                <p class="text-[15px] font-semibold">Tem app novo ({{ apkNovo }}) para esta maquininha.</p>
                <button type="button" class="btn-primario min-h-[48px] w-full text-base" :disabled="instalandoApk" @click="instalarApkNovo">
                  {{ instalandoApk ? 'Baixando pelo Wi-Fi…' : 'Atualizar o app' }}
                </button>
                <p class="text-xs">Depois toque em <b>Instalar</b> e em <b>Abrir</b>. Nada se perde.</p>
                <p v-if="erroApk" class="faixa-erro text-left" role="alert">{{ erroApk }}</p>
              </template>
              <p v-else class="text-[14px]">Tem app novo ({{ apkNovo }}). No navegador desta maquininha, abra <b>conquistapark.com.br/app</b> e instale. Esta é a última vez: depois ele se atualiza por aqui.</p>
            </div>
            <nav class="grid grid-cols-2 gap-3" aria-label="O que fazer">
              <RouterLink v-for="(o, i) in opcoes" :key="o.id" :class="opcoes.length % 2 && i === opcoes.length - 1 ? 'col-span-2' : ''" :to="{ query: { aba: o.id } }" :data-acao="o.id"
                          class="card flex min-h-[124px] flex-col items-center justify-center gap-2 px-3 py-4 text-center transition active:scale-[0.98] active:bg-acao-claro">
                <span class="flex h-12 w-12 items-center justify-center rounded-full bg-acao-claro text-acao">
                  <svg viewBox="0 0 24 24" class="h-7 w-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="o.icone" /></svg>
                </span>
                <span class="text-lg font-bold leading-tight text-ink-900">{{ o.nome }}</span>
                <span class="text-xs leading-tight text-ink-600">{{ o.resumo }}</span>
              </RouterLink>
            </nav>
            <!-- versão e "procurar atualização" foram para Ajustes (21/12/2026); puxar a tela pra baixo continua -->
          </section>
          <ComandaEntrada v-else-if="aba === 'abrir'" />
          <ComandaAtender v-else-if="aba === 'pedido'" :key="aba" :modo="modoAtender" />
          <ComandaAtender v-else-if="aba === 'balanca'" :key="aba" modo="balanca" />
          <ComandaPagar v-else-if="aba === 'pagar'" />
          <ComandaDevolver v-else-if="aba === 'devolver'" />
          <ComandaHoje v-else-if="aba === 'hoje'" />
          <Historico v-else-if="aba === 'historico'" />
          <AjustarLimite v-else-if="aba === 'limite'" />
          <LerCartao v-else-if="aba === 'ler'" />
          <SegundaVia v-else-if="aba === 'segundavia'" />
          <Ajustes v-else-if="aba === 'ajustes'" :quem="quem" :nivel="nivelId" :local="localAtual" @trocar-local="abrirLocais" />
        </ComandaSituacao>
        <!-- os locais de venda (abre ao tocar no cartão do Menu ou em Ajustes → Trocar local) -->
        <div v-if="escolhendoLocal" class="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
             role="dialog" aria-modal="true" aria-label="Local de venda" data-parte="locais" @click.self="escolhendoLocal = false">
          <div class="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-card bg-white p-4 shadow-lg sm:rounded-card">
            <div class="mb-3 flex items-center justify-between gap-3">
              <p class="titulo text-lg font-semibold text-ink-900">Onde esta maquininha atende?</p>
              <button type="button" class="btn-secundario min-h-[44px] px-4 text-sm" @click="escolhendoLocal = false">Fechar</button>
            </div>
            <p v-if="!pontos.length" class="py-6 text-center text-ink-600">Nenhum local de venda cadastrado. Cadastre no painel, em Comandas → Configurações → Locais de venda.</p>
            <ul v-else class="space-y-2">
              <li v-for="p in pontos" :key="p.id">
                <button type="button" class="flex min-h-[56px] w-full items-center justify-between gap-3 rounded-card border px-4 py-2 text-left text-base font-semibold leading-tight transition active:scale-[0.99]"
                        :class="p.id === pontoId ? 'border-acao bg-acao-claro text-acao' : 'border-linha bg-white text-ink-900'" @click="escolherLocal(p.id)">
                  <span class="line-clamp-2 min-w-0">{{ p.nome }}</span>
                  <svg v-if="p.id === pontoId" viewBox="0 0 24 24" class="h-6 w-6 shrink-0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7" /></svg>
                </button>
              </li>
            </ul>
          </div>
        </div>
      </main>
    </template>
  </div>
</template>
