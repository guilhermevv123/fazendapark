<script setup lang="ts">
/**
 * Ajustes (engrenagem do Menu, pedido do dono, 21/12/2026): o que é da MAQUININHA, não do cliente.
 * Desenho de lista de configurações (21/12, dono: "ficou amador"): um cartão de quem é a
 * maquininha no topo e grupos de linhas com ícone, nome, situação e a ação à direita.
 * Nada aqui mexe em conta: a pulseira encostada nesta tela só mostra o número.
 */
import { useLeitorDePulseira, bip } from '~/composables/comandaLeitor'
import { aparelho, mensagemDoErro, online, pendentes, sincronizar, tempoDaInternet } from '~/composables/comandaOffline'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'
import { nfc } from './nfc'
import { apkNovo, apkSeAtualiza, conferirAgora, erroApk, instalandoApk, instalarApkNovo, versaoDasTelas, versaoDoApk } from './atualizacao'

const props = defineProps<{ quem: string; nivel: string; local: string }>()
const emit = defineEmits<{ 'trocar-local': [] }>()

const NIVEIS: Record<string, string> = {
  abertura: 'Abertura de conta', balcao: 'Balcão', atendente: 'Atendente', caixa: 'Caixa', gerente: 'Gerente',
}
const nomeDoNivel = computed(() => NIVEIS[props.nivel] ?? props.nivel)
const codigoDoAparelho = computed(() => aparelho().replace(/^tab-/, '').slice(0, 6).toUpperCase())
const segundos = computed(() => (tempoDaInternet.value / 1000).toFixed(1).replace('.', ','))
const internetFraca = computed(() => online.value && tempoDaInternet.value > 1000)

/* ícones (traço 2, 24×24) */
const ICONE = {
  maquininha: 'M7 2h10a2 2 0 012 2v16a2 2 0 01-2 2H7a2 2 0 01-2-2V4a2 2 0 012-2zM8 5h8v5H8zM9 14h.01M12 14h.01M15 14h.01M9 17h.01M12 17h.01M15 17h.01',
  local: 'M12 21s-7-6.2-7-11.5A7 7 0 0112 2.5a7 7 0 017 7C19 14.8 12 21 12 21zM12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z',
  internet: 'M5 12.55a11 11 0 0114 0M1.42 9a16 16 0 0121.16 0M8.53 16.11a6 6 0 016.95 0M12 20h.01',
  impressora: 'M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6z',
  pulseira: 'M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4',
  atualizar: 'M21 12a9 9 0 11-3-6.7M21 4v5h-5',
  seta: 'M9 6l6 6-6 6',
}

/* impressora: imprime uma via curta de teste e mostra se saiu ou o motivo */
const temImpressora = mostrarImprimir()
const imprimindo = ref(false)
const resultadoImpressora = ref<{ ok: boolean; texto: string } | null>(null)
async function testarImpressora() {
  if (imprimindo.value) return
  imprimindo.value = true
  resultadoImpressora.value = null
  try {
    await imprimirVia({
      titulo: 'Teste da impressora',
      cliente: props.quem ? `Maquininha ${props.quem}` : `Maquininha ${codigoDoAparelho.value}`,
      quando: new Date().toLocaleString('pt-BR', { timeZone: 'America/Bahia' }),
      linhas: [{ qtd: 1, nome: 'Linha de teste', valorCents: 0 }],
      totalRotulo: 'Total',
      totalCents: 0,
      // QR de exemplo (24/12/2026): confere se o QR do ingresso sai legível no papel
      // mesmo formato e tamanho do QR de um ingresso (DT2): na tela Validar ingresso a câmera lê e responde 'QR inválido'
      qrs: [{ texto: 'DT2:teste:00000000-0000-4000-8000-000000000000:TESTE0001:AAAAAAAAAA', legenda: 'QR de teste (não é ingresso)' }],
    })
    resultadoImpressora.value = { ok: true, texto: 'Imprimiu. Confira se a via saiu inteira.' }
  } catch (e) {
    bip('erro')
    resultadoImpressora.value = { ok: false, texto: mensagemDoErro(e, 'A impressora não respondeu.') }
  } finally {
    imprimindo.value = false
  }
}

/* pulseira: só mostra o número lido (pelo NFC daqui ou por leitor USB) */
const lida = ref<{ numero: string; de: string } | null>(null)
useLeitorDePulseira((numero) => {
  const doNfc = nfc.ultima.value && nfc.ultima.value.numero === numero && Date.now() - nfc.ultima.value.em < 1500
  lida.value = { numero, de: doNfc ? 'NFC da maquininha' : 'Leitor USB' }
  bip('ok')
})
const nfcDesligado = computed(() => nfc.existe.value && !nfc.ligado.value)

/* internet: manda a fila agora */
const enviando = ref(false)
const avisoEnvio = ref('')
async function enviarAgora() {
  if (enviando.value) return
  enviando.value = true
  avisoEnvio.value = ''
  try {
    await sincronizar()
    avisoEnvio.value = pendentes.value ? 'Ainda não foi tudo: a maquininha tenta de novo sozinha.' : 'Tudo enviado.'
  } catch (e) {
    avisoEnvio.value = mensagemDoErro(e, 'Não consegui enviar agora. A maquininha tenta de novo sozinha.')
  } finally {
    enviando.value = false
  }
}

/* atualizar: telas novas e app novo */
const procurando = ref(false)
const situacaoAtualizacao = ref<'' | 'nova' | 'em-dia' | 'erro'>('')
async function procurar() {
  if (procurando.value) return
  procurando.value = true
  try {
    const [r] = await Promise.all([conferirAgora(), sincronizar().catch(() => null)])
    situacaoAtualizacao.value = r
    bip(r === 'erro' ? 'erro' : 'ok')
  } finally {
    procurando.value = false
  }
}
const textoAtualizacao = computed(() => procurando.value ? 'Procurando…'
  : situacaoAtualizacao.value === 'nova' ? 'Versão nova baixada: entra ao voltar para o Menu'
  : situacaoAtualizacao.value === 'erro' ? 'Sem internet para conferir agora'
  : situacaoAtualizacao.value === 'em-dia' ? 'Tudo em dia'
  : `App ${versaoDoApk.value || '—'}`)
</script>

<template>
  <div class="mx-auto max-w-xl space-y-5" data-tela="ajustes">
    <!-- QUEM É ESTA MAQUININHA -->
    <section class="card flex items-center gap-3.5 p-4" data-parte="ajuste-maquininha">
      <span class="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-acao text-white">
        <svg viewBox="0 0 24 24" class="h-7 w-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.maquininha" /></svg>
      </span>
      <span class="min-w-0 flex-1">
        <span class="titulo block text-xl font-bold leading-tight text-ink-900">Maquininha {{ quem || codigoDoAparelho }}</span>
        <span class="mt-0.5 block text-sm text-ink-600">{{ nomeDoNivel || 'Sem função' }}<template v-if="local"> · {{ local }}</template></span>
      </span>
    </section>

    <!-- ESTA MAQUININHA -->
    <div>
      <p class="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-ink-500">Esta maquininha</p>
      <section class="card divide-y divide-linha overflow-hidden p-0">
        <button type="button" class="flex min-h-[68px] w-full items-center gap-3 px-4 py-3 text-left transition active:bg-acao-fraco" data-acao="trocar-local" @click="emit('trocar-local')">
          <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
            <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.local" /></svg>
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-[15px] font-semibold text-ink-900">Local de venda</span>
            <span class="line-clamp-2 block text-[13px]" :class="local ? 'text-ink-600' : 'font-semibold text-acao'">{{ local || 'Escolher o local' }}</span>
          </span>
          <svg viewBox="0 0 24 24" class="h-5 w-5 shrink-0 text-ink-400" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.seta" /></svg>
        </button>

        <div class="px-4 py-3" data-parte="ajuste-internet">
          <div class="flex min-h-[44px] items-center gap-3">
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full" :class="online ? 'bg-acao-claro text-acao' : 'bg-erro-claro text-erro'">
              <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.internet" /></svg>
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-[15px] font-semibold text-ink-900">Internet</span>
              <span class="block text-[13px]" :class="internetFraca ? 'font-semibold text-alerta' : 'text-ink-600'">
                {{ !online ? 'Os pedidos ficam guardados até voltar' : tempoDaInternet ? `Resposta em ${segundos} s${internetFraca ? ' · Wi-Fi fraco' : ''}` : 'Conectada' }}
              </span>
            </span>
            <span :class="online ? 'selo-ok' : 'selo-erro'" class="shrink-0">{{ online ? 'Online' : 'Sem internet' }}</span>
          </div>
          <div v-if="pendentes" class="mt-3 flex items-center gap-3 rounded-card bg-alerta-claro px-3 py-2.5">
            <span class="min-w-0 flex-1 text-[13px] font-semibold text-alerta">{{ pendentes }} {{ pendentes === 1 ? 'pedido esperando' : 'pedidos esperando' }} para enviar</span>
            <button type="button" class="btn-primario min-h-[40px] shrink-0 px-4 text-sm" :disabled="enviando || !online" data-acao="enviar-agora" @click="enviarAgora">{{ enviando ? 'Enviando…' : 'Enviar agora' }}</button>
          </div>
          <p v-if="avisoEnvio" class="mt-2 text-[13px] text-ink-700" role="status">{{ avisoEnvio }}</p>
        </div>
      </section>
    </div>

    <!-- TESTES -->
    <div>
      <p class="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-ink-500">Testes</p>
      <section class="card divide-y divide-linha overflow-hidden p-0">
        <div class="px-4 py-3" data-parte="ajuste-impressora">
          <div class="flex min-h-[44px] items-center gap-3">
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
              <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.impressora" /></svg>
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-[15px] font-semibold text-ink-900">Impressora</span>
              <span class="block text-[13px] text-ink-600">{{ temImpressora ? 'Imprime uma via curta' : 'Só no app da maquininha' }}</span>
            </span>
            <button v-if="temImpressora" type="button" class="btn-secundario min-h-[40px] shrink-0 px-4 text-sm" :disabled="imprimindo" data-acao="testar-impressora" @click="testarImpressora">
              {{ imprimindo ? 'Imprimindo…' : 'Testar' }}
            </button>
          </div>
          <p v-if="resultadoImpressora" class="mt-2 flex items-center gap-1.5 text-[13px] font-semibold" :class="resultadoImpressora.ok ? 'text-ok' : 'text-erro'" role="status">
            <svg viewBox="0 0 24 24" class="h-4 w-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path :d="resultadoImpressora.ok ? 'M5 12l5 5L20 7' : 'M18 6L6 18M6 6l12 12'" /></svg>
            {{ resultadoImpressora.texto }}
          </p>
        </div>

        <div class="px-4 py-3" data-parte="ajuste-pulseira">
          <div class="flex min-h-[44px] items-center gap-3">
            <span class="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full" :class="nfcDesligado ? 'bg-erro-claro text-erro' : 'bg-acao-claro text-acao'">
              <span v-if="!nfcDesligado && !lida" class="absolute inset-0 animate-ping rounded-full bg-acao-claro opacity-60" />
              <svg viewBox="0 0 24 24" class="relative h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.pulseira" /></svg>
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-[15px] font-semibold text-ink-900">Pulseira</span>
              <span class="block text-[13px]" :class="nfcDesligado ? 'font-semibold text-erro' : 'text-ink-600'">
                {{ nfcDesligado ? 'NFC desligado: ligue nas configurações do Android' : lida ? lida.de : 'Encoste uma pulseira para testar' }}
              </span>
            </span>
          </div>
          <div v-if="lida" class="mt-3 flex items-center justify-between gap-3 rounded-card bg-acao-fraco px-3 py-2.5 ring-1 ring-inset ring-acao-claro">
            <span class="text-[13px] font-semibold text-ink-700">Número lido</span>
            <span class="font-mono text-xl font-bold tracking-wider text-ink-900" data-parte="numero-lido">{{ lida.numero }}</span>
          </div>
        </div>
      </section>
      <p class="mt-2 px-1 text-xs text-ink-500">Nos testes nenhuma conta é aberta ou mexida.</p>
    </div>

    <!-- ATUALIZAÇÃO -->
    <div>
      <p class="mb-2 px-1 text-xs font-bold uppercase tracking-wider text-ink-500">Atualização</p>
      <section class="card overflow-hidden p-0" data-parte="ajuste-atualizar">
        <div class="px-4 py-3">
          <div class="flex min-h-[44px] items-center gap-3">
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
              <svg viewBox="0 0 24 24" class="h-5 w-5" :class="procurando ? 'animate-spin' : ''" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path :d="ICONE.atualizar" /></svg>
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-[15px] font-semibold text-ink-900">App e telas</span>
              <span class="block text-[13px]" :class="situacaoAtualizacao === 'erro' ? 'font-semibold text-erro' : situacaoAtualizacao === 'em-dia' ? 'font-semibold text-ok' : 'text-ink-600'">{{ textoAtualizacao }}</span>
            </span>
            <button type="button" class="btn-secundario min-h-[40px] shrink-0 px-4 text-sm" :disabled="procurando" data-acao="procurar-atualizacao" @click="procurar">Procurar</button>
          </div>
          <div v-if="apkNovo" class="mt-3 grid gap-2 rounded-card bg-acao-fraco p-3 ring-1 ring-inset ring-acao-claro">
            <template v-if="apkSeAtualiza">
              <p class="text-[13px] font-semibold text-ink-900">Tem app novo ({{ apkNovo }}) para esta maquininha.</p>
              <button type="button" class="btn-primario min-h-[48px] w-full text-base" :disabled="instalandoApk" @click="instalarApkNovo">{{ instalandoApk ? 'Baixando pelo Wi-Fi…' : 'Atualizar o app' }}</button>
              <p class="text-xs text-ink-600">Depois toque em <b>Instalar</b> e em <b>Abrir</b>. Nada se perde.</p>
              <p v-if="erroApk" class="faixa-erro" role="alert">{{ erroApk }}</p>
            </template>
            <p v-else class="text-[13px]">Tem app novo ({{ apkNovo }}). No navegador desta maquininha, abra <b>conquistapark.com.br/app</b> e instale.</p>
          </div>
        </div>
      </section>
    </div>

    <p class="pb-2 text-center text-xs text-ink-500" data-parte="ajuste-sobre">
      App {{ versaoDoApk || '—' }} · Telas {{ versaoDasTelas || 'de fábrica' }} · Código {{ codigoDoAparelho }}
    </p>
  </div>
</template>
