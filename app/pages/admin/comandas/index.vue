<script setup lang="ts">
/**
 * Gestão das comandas (055) — dentro do painel, só pro dono enquanto as comandas estão sendo
 * testadas (`/admin/comandas` não está classificada em `papeis.ts`: master apenas).
 *
 * Sete seções, cada uma com uma pergunta só: como está agora (Visão geral), como fechou o dia
 * e quem saiu sem pagar (Resumo do dia), receber e fechar o caixa (Caixa), de quem é cada conta
 * (Contas), quanto vendeu (Relatórios), o que se vende (Produtos) e as regras (Configurações). Seção e sub-aba moram
 * na URL (`?aba=&ver=`), então o F5 volta no mesmo lugar.
 */
import { chamar } from '~/composables/comandaOffline'
import ComandaSituacao from '~/components/comanda/Situacao.vue'
import ComandaCaixa from '~/components/comanda/Caixa.vue'
import ComandaAoVivo from '~/components/comanda/gestao/AoVivo.vue'
import ComandaClientesAgora from '~/components/comanda/gestao/ClientesAgora.vue'
import ComandaVendas from '~/components/comanda/gestao/Vendas.vue'
import ComandaPedidos from '~/components/comanda/gestao/Pedidos.vue'
import ComandaQuemPagou from '~/components/comanda/gestao/QuemPagou.vue'
import ComandaResumo from '~/components/comanda/gestao/Resumo.vue'
import ComandaContas from '~/components/comanda/gestao/Contas.vue'
import ComandaPendencias from '~/components/comanda/gestao/Pendencias.vue'
import ComandaProdutos from '~/components/comanda/gestao/Produtos.vue'
import ComandaLocais from '~/components/comanda/gestao/Locais.vue'
import ComandaPulseiras from '~/components/comanda/gestao/Pulseiras.vue'
import ComandaEquipe from '~/components/comanda/gestao/Equipe.vue'

definePageMeta({ layout: 'admin' })
useHead({ title: 'Comandas — Gestão' })

type Nivel = 'abertura' | 'balcao' | 'atendente' | 'caixa' | 'gerente'
type Parte = { id: string; nome: string; nivel: Nivel }
type Secao = { id: string; nome: string; resumo: string; nivel: Nivel; partes?: Parte[] }
/*
 * `nivel` é o MESMO que a rota da aba exige (`exigirNivel` em server/api/comandas): Visão geral e
 * Contas → `gestao/aovivo` e `gestao/contas` (caixa); Resumo, Relatórios e Pedidos atrasados →
 * gerente; Caixa → `caixa.get` (atendente); Pulseiras → `pulseiras.get` (caixa); Produtos, Locais
 * e Equipe mudam cardápio, regras e equipe (gerente). Esconder é conforto: quem tranca é a rota.
 */
const SECOES: Secao[] = [
  { id: 'geral', nome: 'Visão geral', nivel: 'caixa', resumo: 'Como está o dia agora: vendas, recebimentos e contas abertas.' },
  // 24/12/2026 (dono): ver no PC quanto cada cliente está gastando agora, ao vivo
  { id: 'aovivo', nome: 'Ao vivo', nivel: 'caixa', resumo: 'Quanto cada cliente está gastando agora. Atualiza sozinho a cada 10 segundos.' },
  { id: 'dia', nome: 'Resumo do dia', nivel: 'gerente', resumo: 'O fechamento do dia: quanto vendeu, quanto entrou e quem saiu sem pagar.' },
  { id: 'caixa', nome: 'Caixa', nivel: 'atendente', resumo: 'Receber dos clientes e fechar o seu caixa no fim do expediente.' },
  { id: 'contas', nome: 'Contas', nivel: 'caixa', resumo: 'Todas as contas dos clientes e os pedidos que chegaram depois da conta fechada.',
    partes: [{ id: 'todas', nome: 'Todas as contas', nivel: 'caixa' }, { id: 'pendencias', nome: 'Pedidos atrasados', nivel: 'gerente' }] },
  { id: 'relatorios', nome: 'Relatórios', nivel: 'gerente', resumo: 'Quanto vendeu, o quê, onde e quando, em qualquer período.',
    partes: [{ id: 'vendas', nome: 'Vendas', nivel: 'gerente' }, { id: 'pagantes', nome: 'Quem pagou', nivel: 'gerente' }, { id: 'pedidos', nome: 'Todos os pedidos', nivel: 'gerente' }] },
  { id: 'produtos', nome: 'Produtos', nivel: 'gerente', resumo: 'O que vocês vendem. Tudo aqui aparece no Novo pedido dos tablets.' },
  { id: 'config', nome: 'Configurações', nivel: 'caixa', resumo: 'Locais de venda, pulseiras, equipe, regras e horário de fechamento.',
    partes: [{ id: 'locais', nome: 'Locais de venda', nivel: 'gerente' }, { id: 'pulseiras', nome: 'Pulseiras', nivel: 'caixa' }, { id: 'equipe', nome: 'Equipe e regras', nivel: 'gerente' }] },
]
const ORDEM: Record<Nivel, number> = { abertura: 0, balcao: 0, atendente: 1, caixa: 2, gerente: 3 }

// o nível de quem está aqui (`/api/comandas/eu` nunca devolve 403: sem nível vem `null`)
const { data: eu } = useFetch<{ nivel: Nivel | null; master: boolean }>('/api/comandas/eu', { key: 'comandas-eu', server: false })
const cobre = (n: Nivel) => !!eu.value?.nivel && ORDEM[eu.value.nivel] >= ORDEM[n]
const secoes = computed(() => SECOES.filter((s) => cobre(s.nivel)).map((s) => ({ ...s, partes: s.partes?.filter((p) => cobre(p.nivel)) })))

const route = useRoute()
const secao = computed(() => secoes.value.find((s) => s.id === route.query.aba) ?? secoes.value[0] ?? null)
const parte = computed(() => secao.value?.partes?.find((p) => p.id === route.query.ver)?.id ?? secao.value?.partes?.[0]?.id ?? '')

// números do topo e a marca de pedidos atrasados no menu
const hoje = ref<any>(null)
let laco: ReturnType<typeof setInterval> | undefined
// `gestao/aovivo` é do caixa pra cima: o atendente não pergunta (cada pergunta seria um 403)
async function carregar() { if (!cobre('caixa')) return; try { hoje.value = await chamar<any>('/api/comandas/gestao/aovivo') } catch { /* espera a próxima */ } }
watch(() => eu.value?.nivel, () => carregar())
onMounted(() => { carregar(); laco = setInterval(carregar, 15_000) })
onBeforeUnmount(() => clearInterval(laco))
const marca = (id: string) => id === 'contas' ? hoje.value?.pendencias || 0 : 0
</script>

<template>
  <div class="space-y-5">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="titulo text-2xl font-bold">Gestão das comandas</h1>
        <p v-if="secao" class="text-sm text-ink-600">{{ secao.resumo }}</p>
      </div>
    </div>

    <!-- seções -->
    <ClientOnly>
    <p v-if="eu && !eu.nivel" class="faixa-aviso">O seu acesso não inclui a gestão das comandas. Peça ao gerente para liberar.</p>
    <!-- celular: as 7 seções em botões (na barra que rola de lado, Produtos e Configurações ficavam fora da tela) -->
    <nav v-if="secoes.length > 1" class="grid grid-cols-2 gap-2 sm:hidden" aria-label="Seções da gestão" data-parte="secoes-celular">
      <NuxtLink v-for="s in secoes" :key="s.id" :to="{ query: { aba: s.id } }"
                class="flex min-h-[44px] items-center justify-center gap-1.5 rounded-card border px-2 text-center text-sm font-semibold"
                :class="secao?.id === s.id ? 'border-acao bg-acao text-white' : 'border-linha bg-white text-ink-700'">
        {{ s.nome }}
        <span v-if="marca(s.id)" class="rounded-full bg-danger-600 px-1.5 text-xs text-white">{{ marca(s.id) }}</span>
      </NuxtLink>
    </nav>
    <nav v-if="secoes.length > 1" class="-mb-px hidden gap-6 overflow-x-auto border-b border-linha sem-barra sm:flex" aria-label="Seções da gestão">
      <NuxtLink v-for="s in secoes" :key="s.id" :to="{ query: { aba: s.id } }"
                class="flex items-center gap-1.5 whitespace-nowrap border-b-2 pb-3 pt-1 text-[15px] font-semibold transition"
                :class="secao?.id === s.id ? 'border-acao text-acao' : 'border-transparent text-ink-600 hover:text-ink-900'">
        {{ s.nome }}
        <span v-if="marca(s.id)" class="rounded-full bg-danger-600 px-1.5 text-xs text-white">{{ marca(s.id) }}</span>
      </NuxtLink>
    </nav>
    </ClientOnly>

    <ClientOnly>
      <NuxtLink v-if="hoje?.pendencias && cobre('gerente') && secao?.id !== 'contas'" :to="{ query: { aba: 'contas', ver: 'pendencias' } }" class="faixa-erro block font-semibold">
        {{ hoje.pendencias }} pedido(s) chegaram depois da conta fechada. Toque para decidir →
      </NuxtLink>
    </ClientOnly>

    <!-- sub-abas da seção -->
    <div v-if="secao?.partes && secao.partes.length > 1" class="flex rounded-card border border-linha bg-white p-1 sm:inline-flex sm:flex-wrap">
      <NuxtLink v-for="p in secao.partes" :key="p.id" :to="{ query: { aba: secao.id, ver: p.id } }"
                class="flex-1 rounded-card px-2 py-2.5 text-center text-sm font-semibold transition sm:flex-none sm:px-4 sm:py-2"
                :class="parte === p.id ? 'bg-acao text-white' : 'text-ink-700 hover:bg-ink-50'">{{ p.nome }}</NuxtLink>
    </div>

    <ClientOnly>
      <template v-if="!secao" />
      <ComandaAoVivo v-else-if="secao.id === 'geral'" />
      <ComandaClientesAgora v-else-if="secao.id === 'aovivo'" />
      <ComandaResumo v-else-if="secao.id === 'dia'" />
      <ComandaSituacao v-else-if="secao.id === 'caixa'" discreta><ComandaCaixa embutido /></ComandaSituacao>
      <template v-else-if="secao.id === 'contas'">
        <ComandaContas v-if="parte === 'todas'" />
        <ComandaPendencias v-else />
      </template>
      <template v-else-if="secao.id === 'relatorios'">
        <ComandaVendas v-if="parte === 'vendas'" />
        <ComandaQuemPagou v-else-if="parte === 'pagantes'" />
        <ComandaPedidos v-else />
      </template>
      <ComandaProdutos v-else-if="secao.id === 'produtos'" />
      <template v-else-if="secao.id === 'config'">
        <ComandaLocais v-if="parte === 'locais'" />
        <ComandaPulseiras v-else-if="parte === 'pulseiras'" />
        <ComandaEquipe v-else />
      </template>
    </ClientOnly>
  </div>
</template>
