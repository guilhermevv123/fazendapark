<script setup lang="ts">
/**
 * Equipe e regras (055): quem usa a comanda e com que nível, o PIN do gerente, e as regras
 * (limite padrão, prazo para desfazer, quem fecha conta). O login das pessoas é o MESMO do
 * painel (Configurações → Equipe); aqui se dá o nível na comanda. O dono também cria aqui o
 * login de um funcionário novo (papel Portaria + nível), que entra no app do tablet.
 */
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import CampoMoeda from '~/components/CampoMoeda.vue'
import { reais } from '~/composables/formato'

const pessoas = ref<any[]>([])
const config = ref<any>(null)
/** os locais de venda ativos, para prender o funcionário a eles (056) */
const locais = ref<{ id: string; nome: string }[]>([])
const erro = ref('')
const aviso = ref('')
async function carregar() {
  try {
    pessoas.value = (await chamar<any>('/api/comandas/equipe')).pessoas
    const e = await chamar<any>('/api/comandas/estado')
    config.value = { ...e.config }
    locais.value = e.pontos ?? []
    erro.value = ''
  } catch (e) { erro.value = mensagemDoErro(e) }
}
onMounted(carregar)

async function nivel(p: any, n: string) {
  try {
    await chamar('/api/comandas/equipe', { method: 'POST', body: { userId: p.id, nivel: n || null } })
    await carregar()
  } catch (e) { erro.value = mensagemDoErro(e) }
}
async function salvarConfig() {
  try {
    config.value = (await chamar<any>('/api/comandas/config', { method: 'POST', body: config.value })).config
    aviso.value = 'Regras salvas.'
  } catch (e) { erro.value = mensagemDoErro(e) }
}
/* ---- criar login de funcionário (só o dono) */
const souDono = computed(() => pessoas.value.some((p) => p.eu && p.master))
const novo = ref<{ nome: string; email: string; senha: string; nivel: string; pontos: string[] }>({ nome: '', email: '', senha: '', nivel: 'atendente', pontos: [] })
const verSenha = ref(false)
const criando = ref(false)
/** o login recém-criado, para o aviso de "pronto" */
const criado = ref<{ nome: string; email: string } | null>(null)
async function criarLogin() {
  erro.value = ''
  criando.value = true
  try {
    const r = await chamar<any>('/api/comandas/equipe', { method: 'POST', body: { criar: novo.value } })
    criado.value = { nome: novo.value.nome.trim(), email: novo.value.email.trim().toLowerCase() }
    novo.value = { nome: '', email: '', senha: '', nivel: 'atendente', pontos: [] }
    await carregar()
  } catch (e) { erro.value = mensagemDoErro(e) } finally { criando.value = false }
}

const nomeDoLocal = (id: string) => locais.value.find((l) => l.id === id)?.nome ?? 'local apagado'
/** a pessoa cujos locais o dono está mudando, e a escolha em andamento */
const mudandoLocal = ref<{ id: string; pontos: string[] } | null>(null)
async function salvarLocais() {
  const m = mudandoLocal.value
  if (!m) return
  try {
    await chamar('/api/comandas/equipe', { method: 'POST', body: { userId: m.id, pontos: m.pontos } })
    mudandoLocal.value = null
    await carregar()
  } catch (e) { erro.value = mensagemDoErro(e) }
}

/* ---- maquininhas sem login (062): o gerente digita o código que aparece na tela dela */
const maquininhas = ref<any[]>([])
const parear = ref({ codigo: '', nome: '', nivel: 'atendente' })
const pareando = ref(false)
async function carregarMaquininhas() {
  try { maquininhas.value = (await chamar<any>('/api/comandas/gestao/maquininhas')).maquininhas } catch (e) { erro.value = mensagemDoErro(e) }
}
/* quem está ligada agora, em que local e com que versão (19/12): atualiza sozinho a cada 20 s */
const telasPublicadas = ref('')
/** o app (APK) mais novo publicado: quem está abaixo dele vê o aviso "Atualizar o app" no Menu */
const apkPublicado = ref('')
let lacoMaquininhas: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  carregarMaquininhas()
  lacoMaquininhas = setInterval(() => { if (!document.hidden) carregarMaquininhas() }, 20_000)
  $fetch<any>('/comandas-app/versao.json', { query: { t: Date.now() } }).then((v) => {
    telasPublicadas.value = String(v?.versao ?? '')
    apkPublicado.value = String(v?.apk?.versao ?? '')
  }).catch(() => {})
})
onBeforeUnmount(() => clearInterval(lacoMaquininhas))
/** "1.19" > "1.9"? por partes, como número */
function apkMaior(a: string, b: string) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}
/** o APK mais novo entre as maquininhas: quem está abaixo dele precisa instalar */
const apkMaisNovo = computed(() => maquininhas.value.reduce((m: string, x: any) => x.versaoApk && (!m || apkMaior(x.versaoApk, m)) ? x.versaoApk : m, ''))
const ligadas = computed(() => maquininhas.value.filter((m) => m.ativa && m.online).length)
const ativas = computed(() => maquininhas.value.filter((m) => m.ativa).length)
/* lista organizada (20/12/2026, dono: "organize mais isso, deixe mais fácil de entender"):
 * ligadas em cima, na ordem do número (01, 02…); desligadas escondidas num botão */
const porNumero = (a: any, b: any) => String(a.nome).localeCompare(String(b.nome), 'pt-BR', { numeric: true })
const listaAtivas = computed(() => maquininhas.value.filter((m) => m.ativa).sort((a, b) => Number(b.online) - Number(a.online) || porNumero(a, b)))
const listaDesligadas = computed(() => maquininhas.value.filter((m) => !m.ativa).sort(porNumero))
const verDesligadas = ref(false)
const apkAlvo = computed(() => apkPublicado.value || apkMaisNovo.value)
/** a situação do app de uma maquininha, em palavras */
function situacaoDoApp(m: any): { texto: string; tom: 'ok' | 'alerta' | 'neutro' } {
  if (!m.versaoApk && !m.versaoTelas) return { texto: 'Versão aparece quando ela ligar', tom: 'neutro' }
  if (m.versaoApk && apkAlvo.value && apkMaior(apkAlvo.value, m.versaoApk)) return { texto: `Precisa do app ${apkAlvo.value} (tem ${m.versaoApk})`, tom: 'alerta' }
  if (telasPublicadas.value && m.versaoTelas && m.versaoTelas !== telasPublicadas.value) return { texto: 'Recebendo a atualização', tom: 'alerta' }
  return { texto: `Em dia · app ${m.versaoApk ?? '—'}`, tom: 'ok' }
}
const precisamApp = computed(() => listaAtivas.value.filter((m) => m.versaoApk && apkAlvo.value && apkMaior(apkAlvo.value, m.versaoApk)).length)
const semLocal = computed(() => listaAtivas.value.filter((m) => !m.local || m.localAtivo === false).length)
const vendidoHojeTodas = computed(() => listaAtivas.value.reduce((s, m) => s + (m.vendidoHojeCents ?? 0), 0))
const recebidoHojeTodas = computed(() => listaAtivas.value.reduce((s, m) => s + (m.recebidoHojeCents ?? 0), 0))
/** "há 5 min", "há 2 h", "19/12 14:30" */
function haQuanto(d: string | null) {
  if (!d) return 'nunca ligou'
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60_000)
  if (min < 1) return 'agora'
  if (min < 60) return `há ${min} min`
  if (min < 24 * 60) return `há ${Math.round(min / 60)} h`
  return `desde ${quando(d)}`
}
async function acaoMaquininha(body: Record<string, any>, ok = '') {
  erro.value = ''
  try {
    await chamar('/api/comandas/gestao/maquininhas', { method: 'POST', body })
    if (ok) aviso.value = ok
    await carregarMaquininhas()
    return true
  } catch (e) { erro.value = mensagemDoErro(e); return false }
}
async function liberarMaquininha() {
  pareando.value = true
  const p = { ...parear.value }
  if (await acaoMaquininha({ acao: 'parear', ...p }, `Maquininha ${p.nome.trim()} liberada. Ela abre sozinha em alguns segundos.`)) {
    parear.value = { codigo: '', nome: '', nivel: p.nivel }
  }
  pareando.value = false
}
/** a maquininha cujo desligamento está esperando o "sim" (sem confirm nativo) */
const desligando = ref<string | null>(null)
const quando = (d: string | null) => d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'nunca'

const NIVEL: Record<string, string> = { abertura: 'Abertura de conta — só abre conta (QR do ingresso e pulseira)', balcao: 'Balcão — só lança pedido', atendente: 'Atendente — lança pedido, vê conta, desfaz o próprio pedido', caixa: 'Caixa — fecha conta, corrige, troca pulseira', gerente: 'Gerente — tudo, inclusive desconto, perdão e cobrança' }
</script>

<template>
  <div class="space-y-4">
    <p v-if="aviso" class="faixa-aviso">{{ aviso }}</p>
    <p v-if="erro" class="faixa-erro">{{ erro }}</p>

    <div v-if="config" class="card space-y-4 p-5">
      <p class="titulo-bloco">Regras</p>
      <label class="flex items-center gap-3 rounded-card p-3" :class="config.ativo ? 'bg-success-50' : 'bg-warning-50'">
        <input v-model="config.ativo" type="checkbox" class="h-6 w-6">
        <span><b>Comandas ligadas para a equipe</b><br><span class="text-sm text-ink-700">Desligado: só o dono entra. Ligado: quem tem nível abaixo entra.</span></span>
      </label>
      <div class="grid gap-3 sm:grid-cols-2">
        <label class="block"><span class="rotulo">Limite padrão por conta (R$ 0 = sem limite)</span><CampoMoeda v-model="config.limitePadraoCents" /></label>
        <label class="block"><span class="rotulo">Avisar quando a conta passar de</span><CampoMoeda v-model="config.avisoContaAltaCents" /></label>
        <label class="block"><span class="rotulo">Horário em que o parque fecha</span><input v-model="config.horaFechamento" type="time" class="campo">
          <span class="mt-1 block text-xs text-ink-600">A partir deste horário, o Resumo do dia conta quem saiu sem pagar.</span></label>
        <label class="block"><span class="rotulo">Minutos para o atendente desfazer o próprio pedido</span><input v-model.number="config.minutosParaDesfazer" type="number" min="0" max="60" class="campo"></label>
        <label class="block" data-parte="acrescimo-presencial"><span class="rotulo">Ingresso comprado na maquininha: quanto a mais que no site</span><CampoMoeda v-model="config.acrescimoPresencialCents" />
          <span class="mt-1 block text-xs text-ink-600">Somado ao preço de cada ingresso do site. A meia-entrada fica com a metade do preço presencial.</span></label>
      </div>
      <label class="flex items-center gap-2"><input v-model="config.atendenteFechaConta" type="checkbox" class="h-5 w-5"> Atendente também pode fechar conta</label>
      <label class="flex items-center gap-2"><input v-model="config.exigeCodigoWhatsapp" type="checkbox" class="h-5 w-5"> Conta sem ingresso exige código no WhatsApp</label>
      <button type="button" class="btn-primario" @click="salvarConfig">Salvar regras</button>
    </div>


    <div class="card space-y-3 p-5" data-parte="maquininhas">
      <div>
        <p class="titulo-bloco">Maquininhas</p>
        <p class="text-sm text-ink-700">A maquininha não tem login. Abra o app nela: aparece um <b>código de 6 números</b>. Digite aqui, dê um nome e escolha a função. Ela abre sozinha e fica assim.</p>
      </div>
      <form class="grid gap-2 sm:grid-cols-[150px_1fr_auto_auto]" @submit.prevent="liberarMaquininha">
        <input v-model="parear.codigo" class="campo font-mono text-lg tracking-[0.15em]" placeholder="000 000" inputmode="numeric" maxlength="7" aria-label="Código da tela da maquininha">
        <input v-model="parear.nome" class="campo" placeholder="Nome (ex.: Bar da piscina 1)" maxlength="60" aria-label="Nome da maquininha">
        <select v-model="parear.nivel" class="campo w-auto" aria-label="Função da maquininha">
          <option v-for="(t, k) in NIVEL" :key="k" :value="k">{{ t.split(' — ')[0] }}</option>
        </select>
        <button type="submit" class="btn-primario" :disabled="pareando || parear.codigo.replace(/\D/g, '').length !== 6 || parear.nome.trim().length < 2">{{ pareando ? 'Liberando…' : 'Liberar' }}</button>
      </form>
      <p class="text-xs text-ink-600">{{ NIVEL[parear.nivel] }}</p>
      <!-- resumo de todas -->
      <div v-if="ativas" class="grid grid-cols-2 gap-2 sm:grid-cols-4" data-parte="maquininhas-ligadas">
        <div class="rounded-card bg-success-50 p-3"><p class="text-xs font-semibold text-ink-700">Ligadas agora</p><p class="text-2xl font-bold tabular-nums text-success-700">{{ ligadas }} <span class="text-base font-semibold text-ink-600">de {{ ativas }}</span></p></div>
        <div class="rounded-card p-3" :class="ativas - ligadas ? 'bg-warning-50' : 'bg-ink-50'"><p class="text-xs font-semibold text-ink-700">Sem sinal</p><p class="text-2xl font-bold tabular-nums">{{ ativas - ligadas }}</p><p class="text-xs text-ink-600">desligada ou sem Wi-Fi</p></div>
        <div class="rounded-card p-3" :class="precisamApp || semLocal ? 'bg-warning-50' : 'bg-ink-50'"><p class="text-xs font-semibold text-ink-700">Precisam de atenção</p><p class="text-2xl font-bold tabular-nums">{{ precisamApp + semLocal }}</p><p class="text-xs text-ink-600">{{ precisamApp }} app velho · {{ semLocal }} sem local</p></div>
        <div class="rounded-card bg-ink-50 p-3"><p class="text-xs font-semibold text-ink-700">Vendido hoje (todas)</p><p class="text-2xl font-bold tabular-nums">{{ reais(vendidoHojeTodas) }}</p><p class="text-xs text-ink-600">recebido {{ reais(recebidoHojeTodas) }}</p></div>
      </div>

      <!-- cabeçalho das colunas (computador) -->
      <div v-if="listaAtivas.length" class="hidden grid-cols-[1.3fr_1.3fr_1fr_1.3fr_auto] gap-3 border-b border-linha pb-2 text-xs font-semibold uppercase tracking-wide text-ink-600 lg:grid">
        <span>Maquininha</span><span>Local de venda</span><span>Hoje</span><span>App</span><span>Função</span>
      </div>
      <ul v-if="listaAtivas.length" class="divide-y divide-linha" data-parte="lista-maquininhas">
        <li v-for="m in listaAtivas" :key="m.id" class="grid gap-2 py-3 lg:grid-cols-[1.3fr_1.3fr_1fr_1.3fr_auto] lg:items-center lg:gap-3">
          <!-- nome e sinal -->
          <div class="min-w-0">
            <p class="flex items-center gap-2 text-base font-bold text-ink-900">
              <span class="inline-block h-3 w-3 shrink-0 rounded-full" :class="m.online ? 'bg-success-600' : 'bg-ink-300'" />{{ m.nome }}
            </p>
            <p class="text-xs" :class="m.online ? 'font-semibold text-success-700' : 'text-ink-600'">{{ m.online ? 'Ligada agora' : `Sem sinal ${haQuanto(m.ultimoUso)}` }}</p>
          </div>
          <!-- local -->
          <div class="min-w-0 text-sm">
            <span class="text-xs text-ink-600 lg:hidden">Local: </span>
            <template v-if="m.local && m.localAtivo !== false"><b>{{ m.local }}</b></template>
            <template v-else-if="m.local"><b class="text-warning-700">{{ m.local }}</b><span class="block text-xs text-warning-700">Este local foi desativado: escolha outro na maquininha</span></template>
            <span v-else class="font-semibold text-warning-700">Sem local escolhido<span class="block text-xs font-normal text-ink-600">Na maquininha: Menu, toque no nome do local no topo</span></span>
          </div>
          <!-- vendas de hoje -->
          <div class="text-sm">
            <span class="text-xs text-ink-600 lg:hidden">Hoje: </span>
            <b class="tabular-nums">{{ reais(m.vendidoHojeCents ?? 0) }}</b>
            <span class="block text-xs text-ink-600">{{ m.pedidosHoje ?? 0 }} pedido(s)<template v-if="m.recebidoHojeCents"> · recebeu {{ reais(m.recebidoHojeCents) }}</template></span>
          </div>
          <!-- app -->
          <div class="text-sm">
            <span class="inline-block rounded px-2 py-0.5 text-xs font-semibold"
                  :class="{ 'bg-success-50 text-success-700': situacaoDoApp(m).tom === 'ok', 'bg-warning-50 text-warning-700': situacaoDoApp(m).tom === 'alerta', 'bg-ink-100 text-ink-700': situacaoDoApp(m).tom === 'neutro' }">{{ situacaoDoApp(m).texto }}</span>
          </div>
          <!-- função, venda de ingresso e desligar -->
          <div class="flex flex-wrap items-center gap-2">
            <label class="flex items-center gap-1.5 text-xs font-semibold text-ink-700" title="Mostra Comprar ingresso na tela Abrir conta desta maquininha" data-parte="vende-ingresso">
              <input type="checkbox" class="h-4 w-4" :checked="m.vendeIngresso"
                     @change="acaoMaquininha({ acao: 'mudar', id: m.id, vendeIngresso: ($event.target as HTMLInputElement).checked }, ($event.target as HTMLInputElement).checked ? `${m.nome} passa a vender ingresso.` : `${m.nome} não vende mais ingresso.`)">
              Vende ingresso
            </label>
            <select :value="m.nivel" class="campo w-auto py-1.5 text-sm" aria-label="Função" @change="acaoMaquininha({ acao: 'mudar', id: m.id, nivel: ($event.target as HTMLSelectElement).value }, 'Função mudada.')">
              <option v-for="(t, k) in NIVEL" :key="k" :value="k">{{ t.split(' — ')[0] }}</option>
            </select>
            <template v-if="desligando === m.id">
              <button type="button" class="btn-erro px-3 py-1.5 text-xs" @click="acaoMaquininha({ acao: 'desligar', id: m.id }, 'Maquininha desligada.'); desligando = null">Sim, desligar</button>
              <button type="button" class="btn-secundario px-3 py-1.5 text-xs" @click="desligando = null">Não</button>
            </template>
            <button v-else type="button" class="text-xs font-semibold text-ink-600 hover:text-danger-700" title="Tira o acesso desta maquininha (ela volta a pedir código)" @click="desligando = m.id">Desligar</button>
          </div>
        </li>
      </ul>
      <p v-if="precisamApp" class="rounded-card bg-warning-50 p-3 text-sm text-ink-800">
        <b>App velho:</b> na maquininha, o Menu mostra o aviso <b>Atualizar o app</b>. Se ela ainda estiver com app 1.20 ou anterior, abra o navegador dela em <b>conquistapark.com.br/app</b> e instale uma vez; depois disso ela se atualiza sozinha pelo Wi-Fi.
      </p>
      <div v-if="listaDesligadas.length">
        <button type="button" class="text-sm font-semibold text-ink-600 hover:text-ink-900" @click="verDesligadas = !verDesligadas">{{ verDesligadas ? 'Esconder' : 'Ver' }} maquininhas desligadas ({{ listaDesligadas.length }})</button>
        <ul v-if="verDesligadas" class="mt-2 divide-y divide-linha opacity-60">
          <li v-for="m in listaDesligadas" :key="m.id" class="py-2 text-sm"><b>{{ m.nome }}</b> <span class="text-xs text-ink-600">· {{ m.modelo || m.aparelho }} · desligada · último sinal {{ quando(m.ultimoUso) }}</span></li>
        </ul>
      </div>
    </div>

    <div v-if="souDono" class="card space-y-3 p-5" data-parte="criar-login">
      <div>
        <p class="titulo-bloco">Criar login de funcionário</p>
        <p class="text-sm text-ink-700">O funcionário entra no <b>app do tablet</b> com este e-mail e esta senha (pode ser simples, tipo 1234).</p>
      </div>
      <form class="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto_auto]" @submit.prevent="criarLogin">
        <input v-model="novo.nome" class="campo" placeholder="Nome (ex.: João do bar)" maxlength="120" aria-label="Nome do funcionário">
        <input v-model="novo.email" type="email" class="campo" placeholder="E-mail do funcionário" autocapitalize="none" spellcheck="false" aria-label="E-mail do funcionário">
        <div class="relative">
          <input v-model="novo.senha" :type="verSenha ? 'text' : 'password'" class="campo pr-16" placeholder="Senha (ex.: 1234)" autocomplete="new-password" aria-label="Senha do funcionário">
          <button type="button" class="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-semibold text-acao" @click="verSenha = !verSenha">{{ verSenha ? 'Esconder' : 'Ver' }}</button>
        </div>
        <select v-model="novo.nivel" class="campo w-auto" aria-label="Nível nas comandas">
          <option value="abertura">Abertura de conta</option>
          <option value="balcao">Balcão</option>
          <option value="atendente">Atendente</option>
          <option value="caixa">Caixa</option>
          <option value="gerente">Gerente</option>
        </select>
        <button type="submit" class="btn-primario" :disabled="criando || novo.nome.trim().length < 2 || !novo.email.includes('@') || novo.senha.trim().length < 4 || (locais.length > 0 && !novo.pontos.length)">{{ criando ? 'Criando…' : 'Criar login' }}</button>
        <fieldset v-if="locais.length" class="sm:col-span-5">
          <legend class="rotulo">Onde ele atende</legend>
          <div class="flex flex-wrap gap-2">
            <label v-for="l in locais" :key="l.id" class="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-card border px-3 text-sm font-semibold"
                   :class="novo.pontos.includes(l.id) ? 'border-acao bg-acao-fraco text-acao' : 'border-linha bg-white text-ink-700'">
              <input v-model="novo.pontos" type="checkbox" :value="l.id" class="h-4 w-4"> {{ l.nome }}
            </label>
          </div>
          <span class="mt-1 block text-xs text-ink-600">Ele só vê e só lança nesses locais, e não consegue trocar. Marque pelo menos um.</span>
        </fieldset>
      </form>
      <div v-if="criado" class="space-y-2 rounded-card border-l-4 border-l-acao bg-acao-fraco p-4" data-parte="login-criado">
        <p class="font-semibold text-ink-900">Login de {{ criado.nome }} criado</p>
        <p class="text-sm text-ink-700">Ele já pode entrar no app do tablet com <b class="font-mono">{{ criado.email }}</b> e a senha que você escolheu.</p>
        <button type="button" class="text-sm font-semibold text-ink-600 hover:text-ink-900" @click="criado = null">Fechar</button>
      </div>
    </div>

    <div class="card p-5">
      <p class="titulo-bloco">Quem usa as comandas</p>
      <p class="text-sm text-ink-700">Quem já tem login no sistema: escolha o nível ao lado do nome.</p>
      <ul class="mt-3 divide-y divide-linha">
        <li v-for="p in pessoas" :key="p.id" class="flex flex-wrap items-center justify-between gap-2 py-3" :class="p.ativo ? '' : 'opacity-50'">
          <span class="min-w-0 [overflow-wrap:anywhere]"><b>{{ p.nome }}</b> <span class="text-sm text-ink-600">{{ p.email }}</span>
            <span v-if="p.soComandas" class="selo-neutro ml-1">só comandas</span>
            <span v-if="!p.master && p.nivel" class="block text-xs text-ink-600">
              Atende em: {{ p.pontos.length ? p.pontos.map(nomeDoLocal).join(', ') : 'todos os locais' }}
              <button v-if="souDono" type="button" class="ml-1 font-semibold text-acao" @click="mudandoLocal = { id: p.id, pontos: [...p.pontos] }">mudar</button>
            </span>
            <span v-if="mudandoLocal?.id === p.id" class="mt-2 flex flex-wrap items-center gap-2">
              <label v-for="l in locais" :key="l.id" class="flex items-center gap-1.5 text-sm">
                <input v-model="mudandoLocal!.pontos" type="checkbox" :value="l.id" class="h-4 w-4"> {{ l.nome }}
              </label>
              <span class="text-xs text-ink-600">(nenhum marcado = todos)</span>
              <button type="button" class="btn-primario px-3 py-1.5 text-xs" @click="salvarLocais">Salvar</button>
              <button type="button" class="btn-secundario px-3 py-1.5 text-xs" @click="mudandoLocal = null">Cancelar</button>
            </span></span>
          <span v-if="p.master" class="selo-ok">Dono — gerente</span>
          <!-- no celular ocupa a linha toda: os nomes dos níveis são longos e, em `w-auto`,
               a caixa passava da tela (529 px numa de 390, 01/12) -->
          <select v-else :value="p.nivel ?? ''" class="campo w-full max-w-full sm:w-auto" @change="nivel(p, ($event.target as HTMLSelectElement).value)">
            <option value="">Sem acesso</option>
            <option v-for="(t, k) in NIVEL" :key="k" :value="k">{{ t }}</option>
          </select>
        </li>
      </ul>
    </div>
  </div>
</template>
