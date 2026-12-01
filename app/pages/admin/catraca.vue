<script setup lang="ts">
/**
 * Catraca — a portaria vista de longe (só o dono: `/admin/catraca` não está em `papeis.ts`).
 *
 * Em cima, cada computador de portaria (a ponte): se está falando com o sistema, a internet,
 * o evento escolhido, leituras guardadas sem internet e cada catraca (conectada ou não, o
 * que leu por último). Embaixo, o diário: tudo o que a ponte fez, do mais novo para o mais
 * velho, com filtro de erros e busca. A tela se atualiza sozinha a cada 5 segundos.
 * Os botões mandam um pedido para a ponte, que ela pega no próximo envio do diário.
 */
import PainelFalha from '~/components/painel/Falha.vue'
import PainelVazio from '~/components/painel/Vazio.vue'

definePageMeta({ layout: 'admin' })
useHead({ title: 'Catraca' })

const route = useRoute()
const router = useRouter()
const nivel = computed(() => (route.query.nivel as string) || 'tudo')
const busca = ref((route.query.busca as string) || '')
const device = computed(() => (route.query.device as string) || '')

const consulta = computed(() => ({
  nivel: nivel.value === 'tudo' ? undefined : nivel.value,
  busca: (route.query.busca as string) || undefined,
  device: device.value || undefined,
  limite: 300,
}))
const { data, pending, error: falha, refresh } = await useFetch<any>('/api/admin/catraca/painel', { query: consulta })

let timer: ReturnType<typeof setInterval> | null = null
onMounted(() => { timer = setInterval(() => { if (!document.hidden) refresh() }, 5000) })
onBeforeUnmount(() => { if (timer) clearInterval(timer) })

function filtrar(q: Record<string, string | undefined>) {
  router.replace({ query: { ...route.query, ...q } })
}
function buscar() { filtrar({ busca: busca.value.trim() || undefined }) }

const enviando = ref('')
const aviso = ref('')
async function pedir(deviceId: string, comando: string, texto: string) {
  enviando.value = deviceId + comando
  aviso.value = ''
  try {
    await $fetch('/api/admin/catraca/comando', { method: 'POST', body: { deviceId, comando } })
    aviso.value = `Pedido enviado: ${texto}. O computador da portaria recebe em alguns segundos.`
  } catch (e: any) {
    aviso.value = `Não deu para enviar o pedido: ${e?.data?.statusMessage || e?.message || 'erro'}`
  } finally {
    enviando.value = ''
  }
}

function contato(seg: number) {
  if (seg < 60) return `há ${seg} s`
  if (seg < 3600) return `há ${Math.round(seg / 60)} min`
  if (seg < 86400) return `há ${Math.round(seg / 3600)} h`
  return `há ${Math.round(seg / 86400)} dias`
}
function situacaoDaPonte(a: any) {
  if (a.segundosSemContato > 45) return { t: 'SEM CONTATO', c: 'selo-erro' }
  if (a.estado?.online === false) return { t: 'SEM INTERNET', c: 'selo-alerta' }
  return { t: 'NO AR', c: 'selo-ok' }
}
function hora(iso: string) {
  const d = new Date(iso)
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
const corDoNivel: Record<string, string> = { erro: 'text-red-700', aviso: 'text-amber-700', info: 'text-tinta-suave' }
const aberta = ref<string | null>(null)
</script>

<template>
  <div>
    <div class="flex flex-wrap items-start justify-between gap-3 py-5">
      <div>
        <h1 class="titulo text-2xl font-semibold text-tinta">Catraca</h1>
        <p class="mt-1 text-tinta-suave">
          O computador da portaria e as catracas, ao vivo. Tudo o que acontece lá aparece aqui.
        </p>
      </div>
      <button class="btn-secundario min-h-[40px]" :disabled="pending" @click="refresh()">Atualizar</button>
    </div>

    <p v-if="aviso" class="card mb-4 text-sm" data-parte="aviso">{{ aviso }}</p>

    <template v-if="data">
      <PainelVazio v-if="!data.aparelhos.length" icone="config" titulo="Nenhum computador de portaria ainda"
                   texto="Quando o programa da portaria (Ponte Conquista Park) for instalado e entrar com o usuário da portaria, ele aparece aqui sozinho." />

      <section v-for="a in data.aparelhos" :key="a.deviceId" class="card mb-4 grid gap-4" data-parte="ponte">
        <header class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <p class="titulo text-lg font-semibold text-ink-900">{{ a.deviceId }}</p>
            <p class="mt-0.5 text-sm text-tinta-suave">
              Último contato {{ contato(a.segundosSemContato) }}
              <template v-if="a.versao"> · versão {{ a.versao }}</template>
            </p>
            <p class="mt-0.5 text-sm text-tinta-suave">
              Evento: <strong>{{ a.estado?.evento?.nome || 'nenhum escolhido' }}</strong>
              · leituras guardadas sem internet: <strong>{{ a.estado?.pendentes ?? 0 }}</strong>
              · lista sem internet: {{ a.estado?.lista ?? 0 }} pulseiras
            </p>
          </div>
          <span :class="situacaoDaPonte(a).c">{{ situacaoDaPonte(a).t }}</span>
        </header>

        <div class="grid gap-3 md:grid-cols-2">
          <div v-for="c in (a.estado?.catracas || [])" :key="c.inner" class="rounded-md border border-linha p-3" data-parte="catraca">
            <div class="flex items-center justify-between gap-2">
              <p class="font-semibold text-tinta">{{ c.nome }} <span class="text-sm font-normal text-tinta-suave">· {{ c.sentido }}</span></p>
              <span v-if="a.segundosSemContato > 45" class="selo-neutro" title="O computador da portaria parou de mandar notícias; isto é o último estado conhecido">SEM NOTÍCIA</span>
              <span v-else :class="c.conectada ? 'selo-ok' : 'selo-erro'">{{ c.conectada ? 'CONECTADA' : 'DESLIGADA' }}</span>
            </div>
            <p class="mt-1 text-sm text-tinta-suave">{{ c.ultima || 'sem leituras ainda' }}</p>
            <p v-if="c.hoje" class="mt-1 text-xs text-tinta-fraca">
              Hoje: {{ c.hoje.liberou || 0 }} liberadas · {{ c.hoje.negou || 0 }} negadas · {{ c.hoje.desistiu || 0 }} não giraram
            </p>
          </div>
        </div>

        <footer class="flex flex-wrap gap-2 border-t border-linha pt-3">
          <button class="btn-secundario min-h-[36px]" :disabled="!!enviando" @click="pedir(a.deviceId, 'reconectar', 'reconectar as catracas')">Reconectar as catracas</button>
          <button class="btn-secundario min-h-[36px]" :disabled="!!enviando" @click="pedir(a.deviceId, 'baixar_lista', 'baixar a lista sem internet')">Baixar a lista de novo</button>
          <button class="btn-secundario min-h-[36px]" :disabled="!!enviando" @click="pedir(a.deviceId, 'enviar_log_completo', 'mandar o log completo')">Pedir o log completo</button>
          <button class="btn-secundario min-h-[36px]" @click="filtrar({ device: device === a.deviceId ? undefined : a.deviceId })">
            {{ device === a.deviceId ? 'Ver todos os computadores' : 'Só este computador' }}
          </button>
        </footer>
      </section>

      <section class="card grid gap-3" data-parte="diario">
        <header class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p class="titulo text-lg font-semibold text-ink-900">Diário</p>
            <p class="text-sm text-tinta-suave">
              Últimas 24 h: {{ data.resumo24h.erro || 0 }} erros · {{ data.resumo24h.aviso || 0 }} avisos · {{ data.resumo24h.info || 0 }} registros
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button v-for="n in [['tudo','Tudo'],['aviso','Avisos e erros'],['erro','Só erros']]" :key="n[0]"
                    :class="nivel === n[0] ? 'btn-primario' : 'btn-secundario'" class="min-h-[36px]"
                    @click="filtrar({ nivel: n[0] === 'tudo' ? undefined : n[0] })">{{ n[1] }}</button>
            <form class="flex gap-2" @submit.prevent="buscar">
              <input v-model="busca" class="campo min-h-[36px]" placeholder="Buscar (pulseira, nome, erro…)">
              <button class="btn-secundario min-h-[36px]">Buscar</button>
            </form>
          </div>
        </header>

        <p v-if="!data.linhas.length" class="text-sm text-tinta-suave">Nada no diário com esse filtro.</p>
        <ul class="divide-y divide-linha">
          <li v-for="l in data.linhas" :key="l.id" class="py-2 text-sm" data-parte="linha">
            <button class="flex w-full flex-wrap items-baseline gap-x-3 text-left" @click="aberta = aberta === l.id ? null : l.id">
              <span class="font-mono text-xs text-tinta-fraca">{{ hora(l.em) }}</span>
              <span :class="corDoNivel[l.nivel]" class="text-xs font-semibold uppercase">{{ l.nivel }}</span>
              <span class="text-xs text-tinta-fraca">{{ l.tipo }}<template v-if="l.catraca"> · {{ l.catraca }}</template></span>
              <span class="text-tinta">{{ l.mensagem }}</span>
            </button>
            <pre v-if="aberta === l.id && l.dados" class="mt-2 overflow-x-auto rounded bg-black/5 p-2 text-xs">{{ JSON.stringify(l.dados, null, 2) }}</pre>
          </li>
        </ul>
      </section>
    </template>

    <p v-else-if="pending" class="card mt-6 text-tinta-suave">Carregando…</p>
    <PainelFalha v-else :falha="falha" o-que="a catraca" :tentar="refresh" />
  </div>
</template>
