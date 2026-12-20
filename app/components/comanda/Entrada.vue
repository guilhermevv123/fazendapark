<script setup lang="ts">
/**
 * Abrir conta na maquininha (19/12/2026, pedido do dono): duas coisas diferentes, dois botões.
 *
 * - **Validar ingresso**: lê o QR (ou digita o código) e mostra "Liberado" ou "Já usado". Dá
 *   baixa pela mesma regra da catraca (`/api/comandas/validar-ingresso`).
 * - **Entregar cartão**: CPF, data de nascimento, telefone e nome completo → o sistema confere o
 *   CPF com a data → encosta o cartão. A idade (menor de 18 = sem bebida) sai da data.
 *   Sem código no WhatsApp. O CPF liga a conta ao cadastro do cliente (ingressos, compras), mas
 *   isso só aparece no painel; aqui fica simples: "Cartão entregue".
 * - **Comprar ingresso** (20/12/2026, pedido do dono): escolhe os ingressos, pega CPF, nascimento,
 *   WhatsApp e nome, recebe (dinheiro/Pix/débito/crédito) e vende pela regra do balcão do painel
 *   (`/api/comandas/vender-ingresso`, dinheiro na bilheteria). Sai impresso um QR por ingresso, o
 *   link vai pro WhatsApp e a tela segue direto pro "Encoste o cartão" com os mesmos dados (CPF).
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { chamar, mensagemDoErro } from '~/composables/comandaOffline'
import LeitorCamera from '~/components/LeitorCamera.vue'
import { reais } from '~/composables/formato'
import { imprimirVia, mostrarImprimir } from '~/composables/impressora'

type Tela = 'escolher' | 'validar' | 'dados' | 'encostar' | 'entregue' | 'comprar' | 'comprador' | 'vendido'
const tela = ref<Tela>('escolher')
const erro = ref('')
const enviando = ref(false)

/* ---------------------------------------------------------------- validar ingresso */
const codigo = ref('')
const resultado = ref<{ ok: boolean; titulo: string; detalhe: string | null } | null>(null)
const veredito = ref<{ chave: number; titulo: string; detalhe: string; classe: string } | null>(null)

async function validar(lido?: string) {
  const valor = (lido ?? codigo.value).trim()
  if (!valor || enviando.value) return
  enviando.value = true
  erro.value = ''
  try {
    const r = await chamar<any>('/api/comandas/validar-ingresso', { method: 'POST', body: lido ? { qr: valor } : { codigo: valor } })
    resultado.value = r
    veredito.value = { chave: Date.now(), titulo: r.titulo, detalhe: r.detalhe ?? '', classe: r.ok ? 'bg-ok text-white' : 'bg-erro text-white' }
    bip(r.ok ? 'ok' : 'erro')
    codigo.value = ''
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally {
    enviando.value = false
  }
}

/* ---------------------------------------------------------------- entregar cartão */
const cpf = ref('')
const telefone = ref('')
const nome = ref('')
const nascimento = ref('')
const conferindo = ref(false)
const menorDoCartao = ref(false)
const entregue = ref<{ nome: string; numero: number | null } | null>(null)
/** Ingresso comprado no site com este CPF (evento ativo): a conta abre ligada a ele. */
const ingressoDoSite = ref<{ codigo: string; evento: string; livres: number } | null>(null)
/** Só as maquininhas marcadas no painel ("Vende ingresso") mostram o Comprar ingresso. */

/*
 * 20/12/2026 (dono: "posso colocar vários números"): o campo cortava no limite, mas quando o valor
 * cortado era igual ao anterior o Vue não redesenhava e o dígito a mais ficava na tela. Agora a
 * máscara escreve de volta no próprio campo, sempre: CPF 11 dígitos, data 8, telefone 11.
 */
function escreverNoCampo(e: Event, texto: string) {
  const el = e.target as HTMLInputElement
  if (el.value !== texto) el.value = texto
  return texto
}
function digitarCpf(e: Event) {
  const d = (e.target as HTMLInputElement).value.replace(/\D/g, '').slice(0, 11)
  cpf.value = escreverNoCampo(e, d.replace(/^(\d{3})(\d)/, '$1.$2').replace(/^(\d{3})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d{1,2})$/, '.$1-$2'))
}
function digitarNascimento(e: Event) {
  const d = (e.target as HTMLInputElement).value.replace(/\D/g, '').slice(0, 8)
  nascimento.value = escreverNoCampo(e, d.replace(/^(\d{2})(\d)/, '$1/$2').replace(/^(\d{2})\/(\d{2})(\d)/, '$1/$2/$3'))
}
/** Dígitos verificadores do CPF (o servidor confere de novo). */
function cpfConfere(v: string): boolean {
  const t = v.replace(/\D/g, '')
  if (t.length !== 11 || /^(\d)\1{10}$/.test(t)) return false
  const dv = (n: number) => { let s = 0; for (let i = 0; i < n; i++) s += Number(t[i]) * (n + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r }
  return dv(9) === Number(t[9]) && dv(10) === Number(t[10])
}
/** "25/03/1990" → idade em anos, ou null se a data não existe / está no futuro / tem mais de 120 anos. */
function idadePela(v: string): number | null {
  const x = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(v)
  if (!x) return null
  const d = +x[1]!, m = +x[2]!, a = +x[3]!
  const dt = new Date(a, m - 1, d)
  if (dt.getFullYear() !== a || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null
  const h = new Date()
  const idade = h.getFullYear() - a - (h.getMonth() + 1 < m || (h.getMonth() + 1 === m && h.getDate() < d) ? 1 : 0)
  return dt > h || idade > 120 ? null : idade
}
const cpfErrado = computed(() => cpf.value.replace(/\D/g, '').length === 11 && !cpfConfere(cpf.value))
const dataErrada = computed(() => nascimento.value.length === 10 && idadePela(nascimento.value) === null)
const idade = computed(() => idadePela(nascimento.value))
function digitarFone(e: Event) {
  const d = (e.target as HTMLInputElement).value.replace(/\D/g, '').slice(0, 11)
  telefone.value = escreverNoCampo(e, d.length > 2 ? `(${d.slice(0, 2)}) ${d.slice(2, d.length > 10 ? 7 : 6)}${d.length > 6 ? '-' + d.slice(d.length > 10 ? 7 : 6) : ''}` : d)
}
const falta = computed(() => {
  const f: string[] = []
  if (!cpfConfere(cpf.value)) f.push('CPF válido')
  if (idade.value === null) f.push('data de nascimento')
  if (telefone.value.replace(/\D/g, '').length < 10) f.push('telefone com DDD')
  if (nome.value.trim().split(/\s+/).filter(Boolean).length < 2) f.push('nome completo')
  return f
})

async function aoEncostar(uid: string) {
  if (tela.value !== 'encostar' || enviando.value) return
  enviando.value = true
  erro.value = ''
  try {
    let pontoId: string | null = null
    try { pontoId = localStorage.getItem('dt_comanda_ponto') || null } catch { /* sem storage */ }
    const r = await chamar<any>('/api/comandas/abrir', {
      method: 'POST',
      body: { uid, modo: 'cartao', pontoId, documento: cpf.value, nascimento: nascimento.value, telefone: telefone.value, nome: nome.value.trim() },
    })
    entregue.value = { nome: nome.value.trim(), numero: r.conta?.numero ?? null }
    bip('ok')
    tela.value = 'entregue'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally {
    enviando.value = false
  }
}
useLeitorDePulseira(aoEncostar, computed(() => tela.value === 'encostar' && !enviando.value))

function inicio() {
  tela.value = 'escolher'
  erro.value = ''
  resultado.value = null
  veredito.value = null
  codigo.value = ''
}
/** Continuar: o servidor confere o CPF com a data de nascimento ANTES de encostar o cartão. */
async function conferirDados() {
  if (falta.value.length || conferindo.value) return
  conferindo.value = true
  erro.value = ''
  try {
    const r = await chamar<any>('/api/comandas/conferir-cpf', { method: 'POST', body: { documento: cpf.value, nascimento: nascimento.value } })
    menorDoCartao.value = !!r.menor
    ingressoDoSite.value = r.ingresso ?? null
    tela.value = 'encostar'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally {
    conferindo.value = false
  }
}
/* ---------------------------------------------------------------- comprar ingresso */
interface Opcao { chave: string; lotId: string; tipoId: string | null; nome: string; precoCents: number; siteCents: number | null; meia: boolean; disponivel: number; semLimite: boolean }
const catalogo = ref<{ eventos: { id: string; nome: string }[]; evento: { id: string; nome: string } | null; motivos: { id: string; nome: string }[] } | null>(null)
const opcoes = ref<Opcao[]>([])
const carrinho = ref<Record<string, number>>({})
const motivoDaMeia = ref<Record<string, string>>({})
const carregando = ref(false)
const forma = ref<'dinheiro' | 'pix' | 'debito' | 'credito' | ''>('')
const recebido = ref('')
const chaveDaVenda = ref('')
const venda = ref<any>(null)
const FORMAS = [['dinheiro', 'Dinheiro'], ['pix', 'Pix'], ['debito', 'Débito'], ['credito', 'Crédito']] as const
const imprimindo = ref(false)

/** uuid v4 sem `crypto.randomUUID` (o WebView do Android 7 não tem) */
function novaChave(): string {
  const b = new Uint8Array(16)
  crypto.getRandomValues(b)
  b[6] = (b[6]! & 0x0f) | 0x40
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

async function carregarIngressos(eventoId?: string) {
  carregando.value = true
  erro.value = ''
  try {
    const r = await chamar<any>('/api/comandas/ingressos-a-venda', { query: eventoId ? { evento: eventoId } : {}, timeout: 15_000 })
    catalogo.value = r
    const lista: Opcao[] = []
    for (const l of r.lotes ?? []) {
      const nomeDoLote = l.setor && l.setor !== l.nome ? `${l.setor} · ${l.nome}` : l.nome
      lista.push({ chave: l.id, lotId: l.id, tipoId: null, nome: nomeDoLote, precoCents: l.balcaoCents, siteCents: l.siteCents ?? null, meia: false, disponivel: l.disponivel, semLimite: !!l.semLimite })
      for (const t of l.tipos ?? []) {
        lista.push({ chave: `${l.id}|${t.id}`, lotId: l.id, tipoId: t.id, nome: `${nomeDoLote} · ${t.nome}`, precoCents: t.balcaoCents, siteCents: t.siteCents ?? null, meia: t.especie === 'meia', disponivel: t.disponivel, semLimite: !!t.semLimite })
      }
    }
    opcoes.value = lista
    carrinho.value = {}
    motivoDaMeia.value = {}
  } catch (e) {
    erro.value = mensagemDoErro(e)
  } finally {
    carregando.value = false
  }
}
function comprarIngresso() {
  cpf.value = ''
  telefone.value = ''
  nome.value = ''
  nascimento.value = ''
  forma.value = ''
  recebido.value = ''
  venda.value = null
  chaveDaVenda.value = novaChave()
  erro.value = ''
  tela.value = 'comprar'
  carregarIngressos()
}
function mudarQtd(o: Opcao, delta: number) {
  const atual = carrinho.value[o.chave] ?? 0
  const teto = o.semLimite ? 50 : Math.min(50, Math.max(0, o.disponivel))
  const novo = Math.max(0, Math.min(teto, atual + delta))
  carrinho.value = { ...carrinho.value, [o.chave]: novo }
}
const escolhidos = computed(() => opcoes.value.filter((o) => (carrinho.value[o.chave] ?? 0) > 0))
const totalDaCompra = computed(() => escolhidos.value.reduce((s, o) => s + o.precoCents * (carrinho.value[o.chave] ?? 0), 0))
const meiaSemMotivo = computed(() => escolhidos.value.some((o) => o.meia && !motivoDaMeia.value[o.chave]))
const recebidoCents = computed(() => {
  const t = recebido.value.replace(/[^\d,]/g, '').replace(',', '.')
  const n = Math.round(Number(t) * 100)
  return Number.isFinite(n) && n > 0 ? n : null
})
const troco = computed(() => (forma.value === 'dinheiro' && recebidoCents.value !== null ? recebidoCents.value - totalDaCompra.value : null))
const faltaNaCompra = computed(() => {
  const f = [...falta.value]
  if (!forma.value) f.push('forma de pagamento')
  if (troco.value !== null && troco.value < 0) f.push('valor recebido maior que o total')
  return f
})

async function vender() {
  if (faltaNaCompra.value.length || enviando.value || !catalogo.value?.evento) return
  enviando.value = true
  erro.value = ''
  try {
    const r = await chamar<any>('/api/comandas/vender-ingresso', {
      method: 'POST',
      timeout: 25_000,
      body: {
        eventoId: catalogo.value.evento.id,
        itens: escolhidos.value.map((o) => ({
          lotId: o.lotId,
          ticketTypeId: o.tipoId,
          quantidade: carrinho.value[o.chave],
          meia: o.meia ? { motivo: motivoDaMeia.value[o.chave] } : null,
        })),
        forma: forma.value,
        recebidoCents: forma.value === 'dinheiro' ? recebidoCents.value : null,
        chave: chaveDaVenda.value,
        comprador: { nome: nome.value.trim(), documento: cpf.value, telefone: telefone.value },
      },
    })
    venda.value = { ...r, linhas: escolhidos.value.map((o) => ({ qtd: carrinho.value[o.chave]!, nome: o.nome, valorCents: o.precoCents * carrinho.value[o.chave]! })) }
    bip('ok')
    tela.value = 'vendido'
    imprimirIngressos()
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally {
    enviando.value = false
  }
}

async function imprimirIngressos() {
  const v = venda.value
  if (!v || imprimindo.value || !mostrarImprimir()) return
  imprimindo.value = true
  try {
    await imprimirVia({
      titulo: (v.ingressos?.length ?? 0) > 1 ? 'Ingressos' : 'Ingresso',
      cliente: nome.value.trim(),
      linhas: v.linhas,
      extras: v.trocoCents ? [{ rotulo: 'Troco', valorCents: v.trocoCents }] : [],
      totalCents: v.totalCents,
      qrs: (v.ingressos ?? []).map((t: any) => ({ texto: t.qr, legenda: [t.tipo ?? t.lote, t.codigo].filter(Boolean).join(' · ') })),
      rodape: 'Apresente o QR na entrada',
    })
  } catch (e) {
    erro.value = mensagemDoErro(e)
  } finally {
    imprimindo.value = false
  }
}

function proximoCartao() {
  cpf.value = ''
  telefone.value = ''
  nome.value = ''
  nascimento.value = ''
  menorDoCartao.value = false
  ingressoDoSite.value = null
  entregue.value = null
  erro.value = ''
  tela.value = 'dados'
}
</script>

<template>
  <div class="mx-auto max-w-4xl space-y-4" data-tela="entrada">
    <p v-if="erro" class="faixa-erro text-base">{{ erro }}</p>

    <!-- ESCOLHER -->
    <section v-if="tela === 'escolher'" class="space-y-4">
      <h1 class="titulo text-2xl font-bold">Abrir conta</h1>
      <button type="button" data-acao="validar-ingresso" class="card flex min-h-[130px] w-full items-center gap-4 px-5 py-5 text-left transition active:scale-[0.99] active:bg-acao-claro" @click="tela = 'validar'">
        <span class="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2M7 12h10" /></svg>
        </span>
        <span>
          <span class="block text-xl font-bold text-ink-900">Validar ingresso</span>
          <span class="block text-sm text-ink-600">Lê o QR e libera a entrada</span>
        </span>
      </button>
      <button type="button" data-acao="entregar-cartao" class="card flex min-h-[130px] w-full items-center gap-4 px-5 py-5 text-left transition active:scale-[0.99] active:bg-acao-claro" @click="proximoCartao">
        <span class="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 012-2h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2zM3 10h18M7 15h3" /></svg>
        </span>
        <span>
          <span class="block text-xl font-bold text-ink-900">Entregar cartão</span>
          <span class="block text-sm text-ink-600">Cartão de consumo com o CPF do cliente</span>
        </span>
      </button>
      <button type="button" data-acao="comprar-ingresso" class="card flex min-h-[130px] w-full items-center gap-4 px-5 py-5 text-left transition active:scale-[0.99] active:bg-acao-claro" @click="comprarIngresso">
        <span class="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-8 w-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8a2 2 0 012-2h14a2 2 0 012 2v2a2 2 0 000 4v2a2 2 0 01-2 2H5a2 2 0 01-2-2v-2a2 2 0 000-4zM14 6v12" /></svg>
        </span>
        <span>
          <span class="block text-xl font-bold text-ink-900">Comprar ingresso</span>
          <span class="block text-sm text-ink-600">Vende, imprime o QR, manda no WhatsApp e entrega o cartão</span>
        </span>
      </button>
    </section>

    <!-- COMPRAR INGRESSO: escolher -->
    <section v-else-if="tela === 'comprar'" class="space-y-4" data-parte="comprar">
      <h1 class="titulo text-2xl font-bold">Comprar ingresso</h1>
      <p v-if="carregando" class="card p-6 text-center text-ink-600">Carregando os ingressos…</p>
      <template v-else-if="catalogo">
        <p v-if="!catalogo.evento" class="card p-6 text-center text-ink-700">Nenhum evento à venda agora. Ative o evento no painel.</p>
        <template v-else>
          <select v-if="catalogo.eventos.length > 1" class="campo text-lg" :value="catalogo.evento.id" @change="carregarIngressos(($event.target as HTMLSelectElement).value)">
            <option v-for="e in catalogo.eventos" :key="e.id" :value="e.id">{{ e.nome }}</option>
          </select>
          <p v-else class="text-ink-600">{{ catalogo.evento.nome }}</p>
          <p v-if="!opcoes.length" class="card p-6 text-center text-ink-700">Nenhum lote ligado para a bilheteria neste evento. No painel, abra o evento → Lotes e ligue o lote com o canal Bilheteria.</p>
          <div v-for="o in opcoes" :key="o.chave" class="card space-y-3 p-4" :data-opcao="o.chave">
            <div>
              <p class="break-words text-lg font-bold leading-snug text-ink-900">{{ o.nome }}</p>
              <p class="mt-1 text-2xl font-bold text-acao">{{ reais(o.precoCents) }}</p>
              <p v-if="(o.siteCents !== null && o.siteCents !== o.precoCents) || !o.semLimite" class="text-sm text-ink-600">
                <span v-if="o.siteCents !== null && o.siteCents !== o.precoCents">No site {{ reais(o.siteCents) }}</span>
                <span v-if="o.siteCents !== null && o.siteCents !== o.precoCents && !o.semLimite"> · </span>
                <span v-if="!o.semLimite">restam {{ o.disponivel }}</span>
              </p>
            </div>
            <div class="flex items-center justify-between gap-3 rounded-card bg-ink-100 p-2">
              <button type="button" class="btn-secundario h-14 w-20 text-3xl" :disabled="!carrinho[o.chave]" @click="mudarQtd(o, -1)">−</button>
              <span class="flex-1 text-center text-3xl font-bold text-ink-900">{{ carrinho[o.chave] ?? 0 }}</span>
              <button type="button" class="btn-primario h-14 w-20 text-3xl" :disabled="!o.semLimite && (carrinho[o.chave] ?? 0) >= o.disponivel" @click="mudarQtd(o, 1)">+</button>
            </div>
            <select v-if="o.meia && carrinho[o.chave]" v-model="motivoDaMeia[o.chave]" class="campo">
              <option value="" disabled>Motivo da meia-entrada</option>
              <option v-for="m in catalogo.motivos" :key="m.id" :value="m.id">{{ m.nome }}</option>
            </select>
          </div>
        </template>
      </template>
      <div class="grid grid-cols-2 gap-3">
        <button type="button" class="btn-secundario min-h-[64px] text-lg" @click="inicio">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] flex-col gap-0.5 px-2 text-lg leading-tight" data-acao="continuar-compra" :disabled="!escolhidos.length || meiaSemMotivo" @click="erro = ''; tela = 'comprador'">
          <span>Continuar</span>
          <span v-if="escolhidos.length" class="whitespace-nowrap text-base font-bold">{{ reais(totalDaCompra) }}</span>
        </button>
      </div>
      <p v-if="meiaSemMotivo" class="text-center text-sm text-erro">Escolha o motivo da meia-entrada.</p>
    </section>

    <!-- COMPRAR INGRESSO: cliente e pagamento -->
    <section v-else-if="tela === 'comprador'" class="space-y-4" data-parte="comprador">
      <h1 class="titulo text-2xl font-bold">Dados do cliente</h1>
      <div class="card space-y-3 p-5">
        <label class="block"><span class="rotulo">CPF</span>
          <input :value="cpf" class="campo text-lg" :class="cpfErrado ? 'border-erro' : ''" inputmode="numeric" maxlength="14" placeholder="000.000.000-00" data-campo="cpf" @input="digitarCpf"></label>
        <p v-if="cpfErrado" class="text-sm font-bold text-erro">CPF inválido. Confira os números.</p>
        <label class="block"><span class="rotulo">Data de nascimento</span>
          <input :value="nascimento" class="campo text-lg" :class="dataErrada ? 'border-erro' : ''" inputmode="numeric" maxlength="10" placeholder="dd/mm/aaaa" data-campo="nascimento" @input="digitarNascimento"></label>
        <p v-if="dataErrada" class="text-sm font-bold text-erro">Data inválida. Confira dia, mês e ano.</p>
        <label class="block"><span class="rotulo">WhatsApp com DDD (recebe o ingresso)</span>
          <input :value="telefone" class="campo text-lg" inputmode="tel" maxlength="15" placeholder="(77) 99999-0000" data-campo="telefone" @input="digitarFone"></label>
        <label class="block"><span class="rotulo">Nome completo</span>
          <input v-model="nome" class="campo text-lg" autocomplete="off" autocapitalize="words" data-campo="nome"></label>
      </div>
      <div class="card space-y-3 p-5">
        <p class="rotulo">Pagamento · total {{ reais(totalDaCompra) }}</p>
        <div class="grid grid-cols-2 gap-2">
          <button v-for="f in FORMAS" :key="f[0]" type="button"
                  class="min-h-[56px] text-lg" :class="forma === f[0] ? 'btn-primario' : 'btn-secundario'" :data-forma="f[0]" @click="forma = f[0]">{{ f[1] }}</button>
        </div>
        <template v-if="forma === 'dinheiro'">
          <label class="block"><span class="rotulo">Recebido (opcional, para o troco)</span>
            <input v-model="recebido" class="campo text-lg" inputmode="decimal" placeholder="0,00" data-campo="recebido"></label>
          <p v-if="troco !== null" class="text-lg font-bold" :class="troco < 0 ? 'text-erro' : 'text-ok'">{{ troco < 0 ? `Faltam ${reais(-troco)}` : `Troco: ${reais(troco)}` }}</p>
        </template>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <button type="button" class="btn-secundario min-h-[64px] text-lg" :disabled="enviando" @click="erro = ''; tela = 'comprar'">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] text-lg" data-acao="vender" :disabled="faltaNaCompra.length > 0 || enviando" @click="vender">{{ enviando ? 'Vendendo…' : `Vender ${reais(totalDaCompra)}` }}</button>
      </div>
      <p v-if="faltaNaCompra.length" class="text-center text-sm text-ink-600">Falta: {{ faltaNaCompra.join(', ') }}.</p>
    </section>

    <!-- COMPRAR INGRESSO: vendido -->
    <section v-else-if="tela === 'vendido' && venda" class="space-y-4" data-parte="vendido">
      <div class="card p-8 text-center">
        <div class="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
          <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
        </div>
        <p class="titulo mt-3 text-2xl font-bold">{{ venda.ingressos?.length > 1 ? `${venda.ingressos.length} ingressos vendidos` : 'Ingresso vendido' }}</p>
        <p class="mt-1 text-lg">{{ reais(venda.totalCents) }}</p>
        <p v-if="venda.trocoCents" class="text-xl font-bold text-ok">Troco: {{ reais(venda.trocoCents) }}</p>
        <p class="mt-1 text-sm text-ink-600">O link do ingresso vai para o WhatsApp {{ telefone }}.</p>
      </div>
      <button type="button" class="btn-primario min-h-[64px] w-full text-lg" data-acao="entregar-cartao-da-compra" :disabled="conferindo" @click="conferirDados">{{ conferindo ? 'Conferindo…' : 'Entregar cartão' }}</button>
      <button v-if="mostrarImprimir()" type="button" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimirIngressos">{{ imprimindo ? 'Imprimindo…' : 'Imprimir de novo' }}</button>
      <button type="button" class="btn-secundario min-h-[56px] w-full" @click="inicio">Sem cartão, voltar ao início</button>
    </section>

    <!-- VALIDAR INGRESSO -->
    <section v-else-if="tela === 'validar'" class="space-y-4">
      <h1 class="titulo text-2xl font-bold">Validar ingresso</h1>
      <LeitorCamera :pausada="enviando" :veredito="veredito" @ler="validar" />
      <div v-if="resultado" class="card p-6 text-center" :class="resultado.ok ? 'bg-success-100' : 'bg-erro-claro'" data-parte="resultado">
        <p class="titulo text-4xl font-bold" :class="resultado.ok ? 'text-ok' : 'text-erro'">{{ resultado.titulo }}</p>
        <p v-if="resultado.detalhe" class="mt-2 text-lg text-ink-800">{{ resultado.detalhe }}</p>
      </div>
      <div class="flex gap-2">
        <input v-model="codigo" class="campo min-w-0 flex-1 text-lg" placeholder="Ou digite o código" autocapitalize="characters" @keydown.enter.prevent="validar()">
        <button type="button" class="btn-primario min-h-[52px] px-5" :disabled="!codigo.trim() || enviando" @click="validar()">Validar</button>
      </div>
      <button type="button" class="btn-secundario min-h-[56px] w-full" @click="inicio">Voltar</button>
    </section>

    <!-- ENTREGAR CARTÃO: dados -->
    <section v-else-if="tela === 'dados'" class="space-y-4">
      <h1 class="titulo text-2xl font-bold">Entregar cartão</h1>
      <div class="card space-y-3 p-5">
        <label class="block"><span class="rotulo">CPF</span>
          <input :value="cpf" class="campo text-lg" :class="cpfErrado ? 'border-erro' : ''" inputmode="numeric" maxlength="14" placeholder="000.000.000-00" data-campo="cpf" @input="digitarCpf"></label>
        <p v-if="cpfErrado" class="text-sm font-bold text-erro" data-aviso="cpf">CPF inválido. Confira os números.</p>
        <label class="block"><span class="rotulo">Data de nascimento</span>
          <input :value="nascimento" class="campo text-lg" :class="dataErrada ? 'border-erro' : ''" inputmode="numeric" maxlength="10" placeholder="dd/mm/aaaa" data-campo="nascimento" @input="digitarNascimento"></label>
        <p v-if="dataErrada" class="text-sm font-bold text-erro" data-aviso="nascimento">Data inválida. Confira dia, mês e ano.</p>
        <p v-else-if="idade !== null && idade < 18" class="text-sm font-bold text-erro" data-aviso="menor">Menor de 18 anos: o cartão não lança bebida alcoólica.</p>
        <label class="block"><span class="rotulo">Telefone com DDD</span>
          <input :value="telefone" class="campo text-lg" inputmode="tel" maxlength="15" placeholder="(77) 99999-0000" data-campo="telefone" @input="digitarFone"></label>
        <label class="block"><span class="rotulo">Nome completo</span>
          <input v-model="nome" class="campo text-lg" autocomplete="off" autocapitalize="words" data-campo="nome"></label>
      </div>
      <div class="grid grid-cols-2 gap-3">
        <button type="button" class="btn-secundario min-h-[64px] text-lg" @click="inicio">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] text-lg" data-acao="continuar" :disabled="falta.length > 0 || conferindo" @click="conferirDados">{{ conferindo ? 'Conferindo…' : 'Continuar' }}</button>
      </div>
      <p v-if="falta.length" class="text-center text-sm text-ink-600">Falta: {{ falta.join(', ') }}.</p>
    </section>

    <!-- ENTREGAR CARTÃO: encostar -->
    <section v-else-if="tela === 'encostar'" class="space-y-4">
      <div class="card flex flex-col items-center gap-3 p-10 text-center">
        <div class="flex h-24 w-24 animate-pulse items-center justify-center rounded-full bg-acao-claro text-acao">
          <svg viewBox="0 0 24 24" class="h-12 w-12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 8.3a6 6 0 010 7.4M9.5 6a10 10 0 010 12M13 3.8a14 14 0 010 16.4" /></svg>
        </div>
        <p class="titulo text-2xl font-bold">{{ enviando ? 'Salvando…' : 'Encoste o cartão' }}</p>
        <p class="line-clamp-2 text-ink-600">{{ nome }}</p>
        <p v-if="ingressoDoSite" class="rounded-md bg-success-100 px-3 py-2 text-sm font-bold text-ok" data-parte="ingresso-do-cpf">
          Ingresso do site encontrado: {{ ingressoDoSite.evento }} (código {{ ingressoDoSite.codigo }}). A conta fica ligada a ele.
        </p>
      </div>
      <button type="button" class="btn-secundario min-h-[56px] w-full" :disabled="enviando" @click="erro = ''; tela = 'dados'">Voltar</button>
    </section>

    <!-- ENTREGUE -->
    <section v-else-if="tela === 'entregue' && entregue" class="space-y-4">
      <div class="card p-8 text-center">
        <div class="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success-100 text-ok">
          <svg viewBox="0 0 24 24" class="h-10 w-10" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M20 6L9 17l-5-5" /></svg>
        </div>
        <p class="titulo mt-3 text-2xl font-bold">Cartão entregue</p>
        <p class="mt-1 line-clamp-2 text-lg">{{ entregue.nome }}</p>
        <p v-if="entregue.numero" class="text-sm text-ink-600">Conta nº {{ entregue.numero }}</p>
      </div>
      <button type="button" class="btn-primario min-h-[64px] w-full text-lg" data-acao="proximo-cartao" @click="proximoCartao">Próximo cartão</button>
      <button type="button" class="btn-secundario min-h-[56px] w-full" @click="inicio">Voltar ao início</button>
    </section>
  </div>
</template>
