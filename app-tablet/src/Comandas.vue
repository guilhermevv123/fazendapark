<script setup lang="ts">
/**
 * O app do tablet das Comandas (055): login e as telas do funcionário (Atender, Pagar e as
 * contas de hoje). Substitui a página `/comanda/<link>` do navegador, que saiu.
 *
 * O login é o MESMO do sistema: o e-mail e a senha que o gerente cria em Configurações →
 * Equipe (`POST /api/auth/entrar`, a sessão de sempre, no cookie). Quem pode usar as comandas,
 * e com que nível, o gerente dá em Comandas → Configurações → Equipe e regras; sem isso o
 * porteiro (`server/middleware/04.comandas.ts`) recusa e o app diz o porquê.
 *
 * As telas são as mesmas do site (`~/components/comanda/*`), com `noAppDoTablet` ligado.
 */
import { aparelho, chamar, ehFaltaDeRede, estado, estadoGuardado, faixaLarga, mensagemDoErro, noAppDoTablet, online, pendentes } from '~/composables/comandaOffline'
import CriarSenha from '~/components/CriarSenha.vue'
import ComandaSituacao from '~/components/comanda/Situacao.vue'
import ComandaAtender from '~/components/comanda/Atender.vue'
import ComandaPagar from '~/components/comanda/Pagar.vue'
import ComandaHoje from '~/components/comanda/Hoje.vue'
import LogoMarca from '~/components/LogoMarca.vue'
import OndasMarca from '~/components/OndasMarca.vue'
import Historico from './Historico.vue'
import { nfc } from './nfc'
import { bip } from '~/composables/comandaLeitor'

noAppDoTablet.value = true
const route = useRoute()
const router = useRouter()

/* ------------------------------------------------------------------ login */
const CHAVE_EMAIL = 'cp_comanda_email'
function lerEmail() { try { return localStorage.getItem(CHAVE_EMAIL) ?? '' } catch { return '' } }
/**
 * Marca de "tem alguém entrado neste tablet" (01/12). Abrindo o app SEM internet não dá pra
 * perguntar ao servidor se a sessão vale; com esta marca e a cópia guardada, o tablet entra
 * direto e atende pela cópia (os pedidos vão pra fila). Sai com o "Sair" ou quando o servidor
 * recusar a sessão — aí ninguém entra sem internet com a cópia de outra pessoa.
 */
const CHAVE_DENTRO = 'cp_comanda_dentro'
function marcarDentro(sim: boolean) {
  try { sim ? localStorage.setItem(CHAVE_DENTRO, '1') : localStorage.removeItem(CHAVE_DENTRO) } catch { /* sem storage */ }
}
function estavaDentro() { try { return localStorage.getItem(CHAVE_DENTRO) === '1' } catch { return false } }

/** 'conferindo': abrindo o app, vendo se a sessão do sistema ainda vale */
const etapa = ref<'conferindo' | 'login' | 'senha_nova' | 'dentro'>('conferindo')
const email = ref(lerEmail())
const senha = ref('')
/** o olhinho: mostra a senha enquanto digita (pedido do dono, 08/12) */
const verSenha = ref(false)
const senhaProvisoria = ref('')
const erro = ref('')
const entrando = ref(false)
const quem = ref('')
const NIVEL: Record<string, string> = { abertura: 'Abertura de conta', balcao: 'Balcão', atendente: 'Atendente', caixa: 'Caixa', gerente: 'Gerente' }
const nivel = ref('')
/** a chave do nível (abertura, balcao, atendente…): decide os botões do menu */
const nivelId = ref('')

/** Com a sessão do sistema aberta, confere o acesso às comandas e entra. */
async function abrirComandas() {
  try {
    const e = await chamar<any>('/api/comandas/estado')
    quem.value = e.eu?.nome ?? ''
    nivel.value = NIVEL[e.eu?.nivel] ?? ''
    nivelId.value = e.eu?.nivel ?? ''
    erro.value = ''
    marcarDentro(true)
    etapa.value = 'dentro'
  } catch (e: any) {
    const status = Number(e?.statusCode ?? e?.status ?? e?.response?.status ?? 0)
    // sem internet, com alguém já entrado e a cópia guardada: entra e atende pela cópia
    const copia = ehFaltaDeRede(e) && estavaDentro() ? estadoGuardado() : null
    if (copia) {
      estado.value = copia
      online.value = false
      quem.value = copia.eu?.nome ?? ''
      nivel.value = NIVEL[copia.eu?.nivel] ?? ''
      nivelId.value = copia.eu?.nivel ?? ''
      erro.value = ''
      etapa.value = 'dentro'
      return
    }
    if (status === 401 || status === 403) marcarDentro(false)
    etapa.value = 'login'
    // 401 ao abrir o app = não tem sessão ainda: só mostra o login, sem erro
    if (status !== 401) erro.value = mensagemDoErro(e, 'Não consegui abrir as comandas agora. Veja a internet e tente de novo.')
  }
}

async function entrar() {
  if (entrando.value) return
  erro.value = ''
  entrando.value = true
  try {
    const r = await $fetch<any>('/api/auth/entrar', { method: 'POST', headers: { 'x-app-comandas': 'tablet' }, body: { email: email.value.trim(), senha: senha.value } })
    try { localStorage.setItem(CHAVE_EMAIL, email.value.trim()) } catch { /* sem storage */ }
    if (r?.trocarSenha) {
      // primeira entrada com a senha que o gerente sorteou: cria a própria antes de usar
      senhaProvisoria.value = senha.value
      quem.value = r.usuario?.nome ?? ''
      etapa.value = 'senha_nova'
    } else {
      await abrirComandas()
    }
  } catch (e: any) {
    erro.value = mensagemDoErro(e, 'Não consegui entrar agora. Veja a internet e tente de novo.')
  } finally {
    senha.value = ''
    entrando.value = false
  }
}

/*
 * Sem botão "Sair" (pedido do dono, 15/12/2026): cada maquininha fica entrada para sempre num
 * acesso e numa função. Para trocar, o gerente tira o acesso no painel (Comandas → Equipe e
 * regras); o servidor recusa e o app volta sozinho pro login (`recusado`).
 */
// o servidor recusou no meio do turno (sessão vencida, acesso tirado): volta pro login
function recusado() {
  marcarDentro(false)
  quem.value = ''
  etapa.value = 'login'
  erro.value = 'Sua entrada venceu. Entre de novo com o seu e-mail e senha.'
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
  const passo = new Event('comanda:voltar', { cancelable: true })
  window.dispatchEvent(passo)
  if (passo.defaultPrevented) return
  if (aba.value !== 'menu') router.replace({ query: {} })
}

onMounted(() => {
  window.addEventListener('comanda:sair', recusado)
  window.addEventListener('voltarAndroid', voltarAndroid)
  abrirComandas()
})
onBeforeUnmount(() => {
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
  abrir: { id: 'abrir', nome: 'Abrir conta', resumo: 'Pulseira e QR do ingresso', icone: 'M12 5v14M5 12h14' },
  pedido: { id: 'pedido', nome: 'Lançar pedido', resumo: 'Cardápio e pulseira', icone: 'M4 6h16M4 12h16M4 18h10' },
  pagar: { id: 'pagar', nome: 'Receber', resumo: 'Fechar a conta do cliente', icone: 'M3 7h18v10H3zM7 12h.01M17 12h.01M12 12a2 2 0 100-.01' },
  hoje: { id: 'hoje', nome: 'Contas de hoje', resumo: 'Achar cliente, conta aberta', icone: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01' },
  historico: { id: 'historico', nome: 'Histórico', resumo: 'O que esta maquininha fez', icone: 'M12 8v4l3 2M3 12a9 9 0 109-9 9 9 0 00-7 3.3M3 4v4h4' },
}
const opcoes = computed<Opcao[]>(() => {
  const ids = nivelId.value === 'abertura' ? ['abrir', 'historico']
    : nivelId.value === 'balcao' ? ['pedido', 'historico']
    : ['abrir', 'pedido', 'pagar', 'hoje', 'historico']
  return ids.map((i) => OPCOES[i])
})
const aba = computed(() => opcoes.value.find((o) => o.id === route.query.aba)?.id ?? 'menu')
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
const localAtual = computed(() => {
  if (!estado.value) return ''
  // o local que a tela de atender escolheu (ela guarda aqui; com local fixo, é o fixo)
  let id = ''
  try { id = localStorage.getItem('dt_comanda_ponto') ?? '' } catch { /* sem storage */ }
  return estado.value.pontos.find((p) => p.id === id)?.nome ?? ''
})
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
// cartão de banco ou celular encostado: não é pulseira, e a tela não muda (ver ehNumeroSorteado)
watch(() => nfc.recusado.value, (em) => {
  if (!em) return
  bip('erro')
  mostrarAvisoNfc('Cartão de banco ou celular não é pulseira. Use a pulseira do Conquista Park.', true, 4000)
})
</script>

<template>
  <div class="min-h-screen bg-fundo-cinza" style="padding-top: env(safe-area-inset-top)">
    <!-- LOGIN: o mesmo desenho do /entrar do site (o roxo da logo de um lado, o formulário do outro) -->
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

      <CriarSenha v-else-if="etapa === 'senha_nova'" :provisoria="senhaProvisoria" :nome="quem"
                  class="animate-rise-in" @pronto="abrirComandas" />

      <form v-else class="grid animate-rise-in gap-5" data-tela="login" @submit.prevent="entrar">
        <div>
          <h1 class="titulo text-[30px] font-semibold tracking-[-0.02em] text-ink-900">Entrar</h1>
          <p class="mt-1 text-[15px] text-ink-600">Use o e-mail e a senha do seu acesso de equipe.</p>
        </div>

        <p v-if="erro" class="faixa-erro" role="alert">{{ erro }}</p>

        <div>
          <label for="email" class="rotulo">E-mail</label>
          <input id="email" v-model="email" type="email" autocomplete="username" required
                 inputmode="email" autocapitalize="none" spellcheck="false"
                 class="campo min-h-[52px] text-base" placeholder="voce@conquistapark.com.br">
        </div>
        <div>
          <label for="senha" class="rotulo">Senha</label>
          <div class="relative">
          <input id="senha" v-model="senha" :type="verSenha ? 'text' : 'password'" autocomplete="current-password" required
                 autocapitalize="none" spellcheck="false" class="campo min-h-[52px] text-base pr-14">
          <button type="button" class="absolute inset-y-0 right-0 flex w-14 items-center justify-center text-ink-600"
                  data-acao="ver-senha" :aria-label="verSenha ? 'Esconder a senha' : 'Mostrar a senha'" :aria-pressed="verSenha"
                  @click="verSenha = !verSenha">
            <svg v-if="!verSenha" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
            <svg v-else width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 17.9A10.4 10.4 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.1-5.9M9.9 5.2A9.1 9.1 0 0 1 12 5c6.5 0 10 7 10 7a18.6 18.6 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M2 2l20 20"/></svg>
          </button>
        </div>
        </div>

        <button type="submit" class="btn-primario min-h-[56px] text-lg" :disabled="entrando || !email.trim() || !senha">
          {{ entrando ? 'Entrando…' : 'Entrar' }}
        </button>
        <p class="text-[13px] text-ink-600">Não tem acesso ou esqueceu a senha? Fale com o gerente.</p>
      </form>
        </div>
      </main>
    </div>

    <!-- COMANDAS -->
    <template v-else>
      <header class="sticky top-0 z-30 border-b border-linha bg-white/95 backdrop-blur">
        <div class="mx-auto flex min-h-[60px] items-center justify-between gap-2 px-4 py-2" :class="coluna">
          <div class="flex min-w-0 items-center gap-2">
            <RouterLink v-if="aba !== 'menu'" :to="{ query: {} }" data-acao="menu"
                        class="btn-secundario flex min-h-[44px] shrink-0 items-center gap-1 px-3 text-sm">
              <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
              Menu
            </RouterLink>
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
          <section v-if="aba === 'menu'" class="space-y-5" data-tela="menu">
            <div class="card flex items-start justify-between gap-3 px-5 py-4" data-parte="maquininha">
              <div class="min-w-0">
                <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Maquininha {{ codigoDoAparelho }}</p>
                <p class="titulo mt-0.5 text-lg font-semibold leading-snug text-ink-900">{{ localAtual || 'Local ainda não escolhido' }}</p>
              </div>
              <div class="flex shrink-0 flex-col items-end gap-1">
                <span :class="online ? 'selo-ok' : 'selo-erro'">{{ online ? 'Com internet' : 'Sem internet' }}</span>
                <span v-if="pendentes" class="text-xs font-semibold text-alerta">{{ pendentes }} {{ pendentes === 1 ? 'pedido' : 'pedidos' }} para enviar</span>
              </div>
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
          </section>
          <ComandaAtender v-else-if="aba === 'abrir' || aba === 'pedido'" :key="aba" :modo="modoAtender" />
          <ComandaPagar v-else-if="aba === 'pagar'" />
          <ComandaHoje v-else-if="aba === 'hoje'" />
          <Historico v-else-if="aba === 'historico'" />
        </ComandaSituacao>
      </main>
    </template>
  </div>
</template>
