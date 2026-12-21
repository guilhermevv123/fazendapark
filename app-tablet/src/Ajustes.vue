<script setup lang="ts">
/**
 * Ajustes (engrenagem do Menu, pedido do dono, 21/12/2026): o que é da MAQUININHA, não do cliente.
 * Local de venda, testar impressora, testar pulseira, internet e fila, atualizar e "sobre".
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
const nomeDoNivel = computed(() => NIVEIS[props.nivel] ?? (props.nivel || '—'))
const codigoDoAparelho = computed(() => aparelho().replace(/^tab-/, '').slice(0, 6).toUpperCase())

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
      cliente: props.quem || `Maquininha ${codigoDoAparelho.value}`,
      quando: new Date().toLocaleString('pt-BR', { timeZone: 'America/Bahia' }),
      linhas: [{ qtd: 1, nome: 'Linha de teste', valorCents: 0 }],
      totalRotulo: 'Total',
      totalCents: 0,
    })
    resultadoImpressora.value = { ok: true, texto: 'Imprimiu. Se o papel saiu inteiro e legível, está tudo certo.' }
  } catch (e) {
    bip('erro')
    resultadoImpressora.value = { ok: false, texto: mensagemDoErro(e, 'A impressora não respondeu.') }
  } finally {
    imprimindo.value = false
  }
}

/* pulseira: só mostra o número lido (pelo NFC daqui ou por leitor USB) */
const lida = ref<{ numero: string; de: string; em: string } | null>(null)
useLeitorDePulseira((numero) => {
  const doNfc = nfc.ultima.value && nfc.ultima.value.numero === numero && Date.now() - nfc.ultima.value.em < 1500
  lida.value = { numero, de: doNfc ? 'NFC da maquininha' : 'Leitor USB', em: new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia' }) }
  bip('ok')
})

/* internet: manda a fila agora */
const enviando = ref(false)
const avisoEnvio = ref('')
async function enviarAgora() {
  if (enviando.value) return
  enviando.value = true
  avisoEnvio.value = ''
  try {
    await sincronizar()
    avisoEnvio.value = pendentes.value ? `Ainda ${pendentes.value === 1 ? 'falta 1 pedido' : `faltam ${pendentes.value} pedidos`}: a maquininha tenta de novo sozinha.` : 'Tudo enviado.'
  } catch (e) {
    avisoEnvio.value = mensagemDoErro(e, 'Não consegui enviar agora. A maquininha tenta de novo sozinha.')
  } finally {
    enviando.value = false
  }
}

/* atualizar: telas novas e app novo */
const procurando = ref(false)
const avisoAtualizacao = ref('')
async function procurar() {
  if (procurando.value) return
  procurando.value = true
  avisoAtualizacao.value = 'Procurando…'
  try {
    const [r] = await Promise.all([conferirAgora(), sincronizar().catch(() => null)])
    avisoAtualizacao.value = r === 'nova' ? 'Versão nova! Ela entra quando você voltar ao Menu.'
      : r === 'erro' ? 'Sem internet para conferir agora. Tente de novo.'
      : 'Tudo atualizado. Esta é a versão mais nova.'
    bip(r === 'erro' ? 'erro' : 'ok')
  } finally {
    procurando.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-xl space-y-3" data-tela="ajustes">
    <!-- LOCAL DE VENDA -->
    <section class="card space-y-2 p-4" data-parte="ajuste-local">
      <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Local de venda</p>
      <p class="titulo line-clamp-2 break-words text-lg font-semibold" :class="local ? 'text-ink-900' : 'text-acao'">{{ local || 'Nenhum escolhido' }}</p>
      <button type="button" class="btn-secundario min-h-[48px] w-full text-base" data-acao="trocar-local" @click="emit('trocar-local')">Trocar local</button>
    </section>

    <!-- IMPRESSORA -->
    <section class="card space-y-2 p-4" data-parte="ajuste-impressora">
      <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Impressora</p>
      <template v-if="temImpressora">
        <button type="button" class="btn-primario min-h-[48px] w-full text-base" :disabled="imprimindo" data-acao="testar-impressora" @click="testarImpressora">
          {{ imprimindo ? 'Imprimindo…' : 'Testar impressora' }}
        </button>
        <p v-if="resultadoImpressora" :class="resultadoImpressora.ok ? 'faixa-aviso' : 'faixa-erro'" class="text-sm" role="status">{{ resultadoImpressora.texto }}</p>
      </template>
      <p v-else class="text-sm text-ink-600">A impressora só funciona no app instalado na maquininha.</p>
    </section>

    <!-- PULSEIRA -->
    <section class="card space-y-2 p-4" data-parte="ajuste-pulseira">
      <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Testar pulseira</p>
      <p v-if="nfc.existe.value && !nfc.ligado.value" class="faixa-erro text-sm">O NFC está desligado. Ligue em Configurações do Android → NFC.</p>
      <p v-else class="text-sm text-ink-600">Encoste uma pulseira: aqui só aparece o número, nenhuma conta é mexida.</p>
      <div v-if="lida" class="rounded-card bg-acao-claro px-3 py-2.5">
        <p class="font-mono text-2xl font-bold tracking-wider text-ink-900" data-parte="numero-lido">{{ lida.numero }}</p>
        <p class="text-xs text-ink-600">{{ lida.de }} · {{ lida.em }}</p>
      </div>
    </section>

    <!-- INTERNET -->
    <section class="card space-y-2 p-4" data-parte="ajuste-internet">
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Internet</p>
        <span :class="online ? 'selo-ok' : 'selo-erro'">{{ online ? 'Com internet' : 'Sem internet' }}</span>
      </div>
      <p v-if="online && tempoDaInternet" class="text-sm" :class="tempoDaInternet > 1000 ? 'font-semibold text-alerta' : 'text-ink-600'">
        Resposta em {{ (tempoDaInternet / 1000).toFixed(1).replace('.', ',') }} s{{ tempoDaInternet > 1000 ? ': o Wi-Fi daqui está fraco' : '' }}
      </p>
      <p class="text-sm" :class="pendentes ? 'font-semibold text-alerta' : 'text-ink-600'">
        {{ pendentes ? `${pendentes} ${pendentes === 1 ? 'pedido esperando' : 'pedidos esperando'} para enviar` : 'Nenhum pedido esperando para enviar' }}
      </p>
      <button v-if="pendentes" type="button" class="btn-primario min-h-[48px] w-full text-base" :disabled="enviando" data-acao="enviar-agora" @click="enviarAgora">
        {{ enviando ? 'Enviando…' : 'Enviar agora' }}
      </button>
      <p v-if="avisoEnvio" class="text-sm text-ink-700" role="status">{{ avisoEnvio }}</p>
    </section>

    <!-- ATUALIZAR -->
    <section class="card space-y-2 p-4" data-parte="ajuste-atualizar">
      <p class="text-xs font-bold uppercase tracking-wider text-ink-600">Atualizar</p>
      <template v-if="apkNovo && apkSeAtualiza">
        <p class="text-sm font-semibold">Tem app novo ({{ apkNovo }}) para esta maquininha.</p>
        <button type="button" class="btn-primario min-h-[48px] w-full text-base" :disabled="instalandoApk" @click="instalarApkNovo">
          {{ instalandoApk ? 'Baixando pelo Wi-Fi…' : 'Atualizar o app' }}
        </button>
        <p class="text-xs text-ink-600">Depois toque em <b>Instalar</b> e em <b>Abrir</b>. Nada se perde.</p>
        <p v-if="erroApk" class="faixa-erro text-sm" role="alert">{{ erroApk }}</p>
      </template>
      <p v-else-if="apkNovo" class="text-sm">Tem app novo ({{ apkNovo }}). No navegador desta maquininha, abra <b>conquistapark.com.br/app</b> e instale.</p>
      <button type="button" class="btn-secundario min-h-[48px] w-full text-base" :disabled="procurando" data-acao="procurar-atualizacao" @click="procurar">
        {{ procurando ? 'Procurando…' : 'Procurar atualização' }}
      </button>
      <p v-if="avisoAtualizacao && !procurando" class="text-sm text-ink-700" role="status">{{ avisoAtualizacao }}</p>
    </section>

    <!-- SOBRE -->
    <section class="card p-4" data-parte="ajuste-sobre">
      <p class="mb-2 text-xs font-bold uppercase tracking-wider text-ink-600">Sobre esta maquininha</p>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
        <dt class="text-ink-600">Nome</dt><dd class="break-words text-right font-semibold">{{ quem || '—' }}</dd>
        <dt class="text-ink-600">Função</dt><dd class="text-right font-semibold">{{ nomeDoNivel }}</dd>
        <dt class="text-ink-600">Código</dt><dd class="text-right font-mono font-semibold">{{ codigoDoAparelho }}</dd>
        <dt class="text-ink-600">App</dt><dd class="text-right font-semibold">{{ versaoDoApk || '—' }}</dd>
        <dt class="text-ink-600">Telas</dt><dd class="break-all text-right font-mono font-semibold">{{ versaoDasTelas || 'de fábrica' }}</dd>
      </dl>
    </section>
  </div>
</template>
