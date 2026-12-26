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
 * - **Comprar ingresso** (20/12/2026, pedido do dono): escolhe os ingressos, recebe
 *   (dinheiro/Pix/débito/crédito) e vende pela regra do balcão do painel. SEM nome nem CPF, que
 *   ficam na entrega do cartão; só o telefone, opcional (25/12/2026, dono).
 *   (`/api/comandas/vender-ingresso`, dinheiro na bilheteria). A venda JÁ DÁ A ENTRADA
 *   (25/12/2026, dono: "a moça está vendendo e lendo o QR; faz o papel menor e sem o QR") e sai UM
 *   papel pequeno por venda. Só o ingresso que não vale agora (outro dia) sai com o QR dele.
 *   Entregar o cartão é outra etapa, fora daqui (dono, 20/12/2026).
 * - **Devolver ingresso** (25/12/2026, dono): cada ingresso vendido aqui sai no papel com um código de
 *   6 números; digita o código (ou toca na lista de hoje), escolhe o motivo e confirma. Devolve UM
 *   ingresso (combo inteiro) e desfaz a entrada dele. Só caixa e gerente.
 *
 * Validar ingresso (QR) também imprime um papelzinho "Entrada liberada" com o tipo (25/12/2026).
 */
import { bip, useLeitorDePulseira } from '~/composables/comandaLeitor'
import { subirAoMudar } from '~/composables/topo'
import { chamar, estado, mensagemDoErro, noAppDoTablet } from '~/composables/comandaOffline'
import LeitorCamera from '~/components/LeitorCamera.vue'
import ComandaPixQr from '~/components/comanda/PixQr.vue'
import { digitosDoCelular, reais } from '~/composables/formato'
import { imprimirPorTras, imprimirVia, mostrarImprimir } from '~/composables/impressora'

type Tela = 'escolher' | 'validar' | 'dados' | 'encostar' | 'entregue' | 'comprar' | 'comprador' | 'vendido' | 'devolver' | 'devolverConfirma' | 'devolvido'
const tela = ref<Tela>('escolher')
subirAoMudar(tela) // cada passo começa do topo (24/12/2026)
const erro = ref('')
const enviando = ref(false)

/* ---------------------------------------------------------------- validar ingresso */
const codigo = ref('')
const resultado = ref<{ ok: boolean; titulo: string; detalhe: string | null; chave?: number } | null>(null)
/** quantos ingressos esta tela liberou desde que abriu (o porteiro conta as pessoas) */
const liberadosAgora = ref(0)
const veredito = ref<{ chave: number; titulo: string; detalhe: string; classe: string } | null>(null)

async function validar(lido?: string) {
  const valor = (lido ?? codigo.value).trim()
  if (!valor || enviando.value) return
  enviando.value = true
  erro.value = ''
  resultado.value = null // o verde da pessoa anterior sai da tela já na leitura nova
  try {
    const r = await chamar<any>('/api/comandas/validar-ingresso', { method: 'POST', body: lido ? { qr: valor } : { codigo: valor } })
    resultado.value = { ...r, chave: Date.now() }
    if (r.ok) liberadosAgora.value += Number(r.papel?.pessoas ?? 1)
    veredito.value = { chave: Date.now(), titulo: r.titulo, detalhe: r.detalhe ?? '', classe: r.ok ? 'bg-ok text-white' : 'bg-erro text-white' }
    bip(r.ok ? 'ok' : 'erro')
    codigo.value = ''
    if (r.ok && r.papel) papelDaEntrada(r.papel)
  } catch (e) {
    bip('erro')
    // sem resposta: NÃO libera (auditoria 25/12/2026) — vermelho grande, ler de novo
    resultado.value = { ok: false, titulo: 'Não confirmou', detalhe: `${mensagemDoErro(e)} Leia o QR de novo.`, chave: Date.now() }
  } finally {
    enviando.value = false
  }
}

/** "Meia-entrada (idoso 65+ ou PCD)" → "Meia-entrada": no papel a regra não precisa sair */
const tipoCurto = (t: string | null | undefined) => String(t ?? '').replace(/\s*\([^)]*\)/g, '').trim()
/** papelzinho da leitura: quantas pessoas, de que tipo, se é combo. Sai por trás; a fila não espera */
const erroDoPapel = ref('')
function papelDaEntrada(p: { pessoas: number; titular: string | null; tipo: string | null; lote: string | null; combo: { inteiro: boolean; seq: number; tamanho: number } | null }) {
  if (!mostrarImprimir()) return
  const linhas = p.combo?.inteiro ? [`Combo de ${p.combo.tamanho} pessoas`]
    : [tipoCurto(p.tipo) || 'Inteira', ...(p.combo ? [`Pessoa ${p.combo.seq} de ${p.combo.tamanho} do combo`] : [])]
  imprimirPorTras({
    compacto: true, mini: true,
    titulo: p.pessoas > 1 ? `${p.pessoas} entradas liberadas` : 'Entrada liberada',
    linhas: linhas.map((nome) => ({ qtd: 1, nome, valorCents: 0 })), totalCents: 0, cliente: p.titular,
  }).then(() => { erroDoPapel.value = '' }, (e) => { erroDoPapel.value = `A entrada valeu, mas o papel não saiu. ${mensagemDoErro(e)}` })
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
  const d = digitosDoCelular((e.target as HTMLInputElement).value)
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

/* "Voltar" do topo e do Android (21/12/2026, dono): um passo por vez; da escolha vai ao Menu */
function voltarUmPasso(e: Event) {
  if (tela.value === 'escolher') return
  e.preventDefault()
  if (enviando.value) return
  erro.value = ''
  if (tela.value === 'encostar') tela.value = 'dados'
  else if (tela.value === 'comprador') tela.value = 'comprar'
  else if (tela.value === 'devolverConfirma') tela.value = 'devolver'
  else inicio()
}
onMounted(() => window.addEventListener('comanda:voltar', voltarUmPasso))
onBeforeUnmount(() => window.removeEventListener('comanda:voltar', voltarUmPasso))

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
interface Opcao { chave: string; lotId: string; tipoId: string | null; grupo: string; nome: string; especie: 'inteira' | 'meia' | 'gratuito'; precoCents: number; siteCents: number | null; meia: boolean; disponivel: number; semLimite: boolean }
/**
 * Quem tem direito a cada espécie, dito na tela (regra do parque, a mesma do robô do WhatsApp:
 * até 3 anos, autista e cadeirante não pagam; idoso 65+ e PCD pagam meia; a partir de 4 anos, inteira).
 */
const AJUDA: Record<Opcao['especie'], string> = {
  inteira: 'A partir de 4 anos',
  meia: 'Idoso (65 anos ou mais) ou pessoa com deficiência. Peça o documento.',
  gratuito: 'Peça o documento (certidão, laudo ou carteira).',
}
/** as opções em blocos por lote, na ordem do catálogo */
const grupos = computed(() => {
  const g: { nome: string; opcoes: Opcao[] }[] = []
  for (const o of opcoes.value) {
    const ultimo = g[g.length - 1]
    if (ultimo && ultimo.nome === o.grupo) ultimo.opcoes.push(o)
    else g.push({ nome: o.grupo, opcoes: [o] })
  }
  return g
})
const catalogo = ref<{ eventos: { id: string; nome: string }[]; evento: { id: string; nome: string } | null; motivos: { id: string; nome: string }[] } | null>(null)
const opcoes = ref<Opcao[]>([])
const carrinho = ref<Record<string, number>>({})
const motivoDaMeia = ref<Record<string, string>>({})
const carregando = ref(false)
const forma = ref<'dinheiro' | 'pix' | 'debito' | 'credito' | ''>('')
const recebido = ref('')
const chaveDaVenda = ref('')
/** meia na hora: só idoso e PCD (dono, 25/11/2026 e 25/12/2026) */
const motivosDaMeia = computed(() => (catalogo.value?.motivos ?? []).filter((m: any) => m.id === 'idoso' || m.id === 'pcd'))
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
      const tipos = l.tipos ?? []
      // lote com tipos (Inteira / Meia / Gratuito) vende SÓ pelos tipos, como no site;
      // sem tipo, o próprio lote é a opção (inteira)
      if (!tipos.length) {
        lista.push({ chave: l.id, lotId: l.id, tipoId: null, grupo: l.nome, nome: 'Inteira', especie: 'inteira', precoCents: l.balcaoCents, siteCents: l.siteCents ?? null, meia: false, disponivel: l.disponivel, semLimite: !!l.semLimite })
      }
      for (const t of tipos) {
        lista.push({ chave: `${l.id}|${t.id}`, lotId: l.id, tipoId: t.id, grupo: l.nome, nome: t.nome, especie: t.especie ?? 'inteira', precoCents: t.balcaoCents, siteCents: t.siteCents ?? null, meia: t.especie === 'meia', disponivel: t.disponivel, semLimite: !!t.semLimite })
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
  pixAberto.value = null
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
const qtdNoCarrinho = computed(() => escolhidos.value.reduce((s, o) => s + (carrinho.value[o.chave] ?? 0), 0))
const meiaSemMotivo = computed(() => escolhidos.value.some((o) => o.meia && !motivoDaMeia.value[o.chave]))
const recebidoCents = computed(() => {
  const t = recebido.value.replace(/[^\d,]/g, '').replace(',', '.')
  const n = Math.round(Number(t) * 100)
  return Number.isFinite(n) && n > 0 ? n : null
})
const troco = computed(() => (forma.value === 'dinheiro' && recebidoCents.value !== null ? recebidoCents.value - totalDaCompra.value : null))
const faltaNaCompra = computed(() => {
  const f: string[] = []
  // o telefone é opcional; começou a digitar, tem que estar inteiro
  const digitos = telefone.value.replace(/\D/g, '').length
  if (digitos > 0 && digitos < 10) f.push('telefone completo, com DDD')
  // só gratuito (R$ 0): não tem o que receber
  if (!forma.value && totalDaCompra.value > 0) f.push('forma de pagamento')
  if (troco.value !== null && troco.value < 0) f.push('valor recebido maior que o total')
  return f
})

/** Pix: o QR Code no lugar da tela, com a venda inteira. O ingresso só sai quando o Asaas confirma. */
const pixAberto = ref<{ ingresso: Record<string, any>; valorCents: number } | null>(null)
/** o que vai na venda, igual para o dinheiro, o cartão e o QR Code */
const corpoDaVenda = () => ({
  eventoId: catalogo.value!.evento!.id,
  itens: escolhidos.value.map((o) => ({
    lotId: o.lotId,
    ticketTypeId: o.tipoId,
    quantidade: carrinho.value[o.chave],
    meia: o.meia ? { motivo: motivoDaMeia.value[o.chave] } : null,
  })),
  chave: chaveDaVenda.value,
  comprador: telefone.value ? { telefone: telefone.value } : null,
  entrarAgora: true,
})
function vendaPronta(r: any) {
  pixAberto.value = null
  venda.value = { ...r, linhas: escolhidos.value.map((o) => ({ qtd: carrinho.value[o.chave]!, nome: `${o.grupo} · ${o.nome}`, tipo: o.nome, valorCents: o.precoCents * carrinho.value[o.chave]! })),
    // o preço de cada opção, pra pôr o valor no papel de cada ingresso
    precos: escolhidos.value.map((o) => ({ grupo: o.grupo, tipo: o.tipoId ? o.nome : null, nome: o.nome, precoCents: o.precoCents })) }
  bip('ok')
  tela.value = 'vendido'
  imprimirIngressos()
}

async function vender() {
  if (faltaNaCompra.value.length || enviando.value || !catalogo.value?.evento) return
  if (totalDaCompra.value > 0 && forma.value === 'pix') {
    erro.value = ''
    pixAberto.value = { ingresso: corpoDaVenda(), valorCents: totalDaCompra.value }
    return
  }
  enviando.value = true
  erro.value = ''
  try {
    const r = await chamar<any>('/api/comandas/vender-ingresso', {
      method: 'POST',
      timeout: 25_000,
      body: {
        ...corpoDaVenda(),
        // R$ 0 (só gratuito) entra como dinheiro sem troco: o caixa não muda
        forma: totalDaCompra.value > 0 ? forma.value : 'dinheiro',
        recebidoCents: totalDaCompra.value > 0 && forma.value === 'dinheiro' ? recebidoCents.value : null,
      },
    })
    vendaPronta(r)
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally {
    enviando.value = false
  }
}

/** o papel de cada ingresso: o tipo (Inteira, Meia…) e o valor dele */
function linhaDoIngresso(v: any, t: any): { nome: string; valorCents: number | null } {
  const p = (v.precos ?? []).find((x: any) => x.grupo === t.lote && (x.tipo == null || x.tipo === t.tipo))
  const tipo = t.tipo && t.tipo !== t.lote ? t.tipo : (p?.nome ?? 'Inteira')
  return { nome: `${t.lote ?? 'Ingresso'} · ${tipo}`, valorCents: p ? p.precoCents : null }
}
/** uma linha por ingresso (combo é um só): "Inteira R$ 40,00" e o código de devolução */
function codigosDaVenda(v: any): { esq: string; dir: string }[] {
  return (v.ingressos ?? []).filter((t: any) => t.devolucao && (t.comboSeq ?? 1) === 1).map((t: any) => {
    const l = (v.precos ?? []).find((x: any) => x.grupo === t.lote && (x.tipo == null || x.tipo === t.tipo))
    return { esq: `${tipoCurto(t.tipo) || 'Inteira'} ${l?.precoCents ? reais(l.precoCents) : 'grátis'}`, dir: String(t.devolucao) }
  })
}
/** a venda já deu a entrada: quem entrou, e o que ainda precisa do QR (ingresso de outro dia) */
const pessoasQueEntraram = (v: any): number => (v?.ingressos ?? []).filter((t: any) => t.entrou).reduce((s: number, t: any) => s + (Number(t.pessoas) || 1), 0)
const semEntrada = (v: any): any[] => (v?.ingressos ?? []).filter((t: any) => t.qr && (!t.entrou || t.voltaOutroDia))
/** "Imprimindo 2 de 5…" */
const progressoDaImpressao = ref('')
async function imprimirIngressos() {
  const v = venda.value
  if (!v || imprimindo.value || !mostrarImprimir()) return
  imprimindo.value = true
  const ingressos = semEntrada(v)
  const entraram = pessoasQueEntraram(v)
  const total = 1 + ingressos.length
  try {
    progressoDaImpressao.value = total > 1 ? `Imprimindo 1 de ${total}…` : 'Imprimindo…'
    // o papel da venda, UM só e pequeno: quantos entraram, de qual tipo e o total
    await imprimirVia({
      compacto: true,
      mini: true,
      titulo: entraram ? `${entraram} ${entraram === 1 ? 'entrada liberada' : 'entradas liberadas'}` : 'Comprovante de compra',
      linhas: [{ qtd: 1, nome: v.totalCents ? `TOTAL ${reais(v.totalCents)}` : 'Grátis', valorCents: v.totalCents }],
      // um código de 6 números por ingresso: é com ele que se devolve (Abrir conta → Devolver ingresso)
      colunas: codigosDaVenda(v),
      totalCents: v.totalCents,
      rodape: 'Código para devolução',
    })
    // só o que NÃO entrou agora (ingresso de outro dia) sai com o QR, um papel por pessoa
    for (let i = 0; i < ingressos.length; i++) {
      const t = ingressos[i]
      const l = linhaDoIngresso(v, t)
      progressoDaImpressao.value = `Imprimindo ${i + 2} de ${total}…`
      // papel curto (dono, 25/12/2026: "economize papel"): sem logo nem tabela, só o essencial e o QR
      await imprimirVia({
        compacto: true,
        titulo: ingressos.length > 1 ? `Ingresso ${i + 1} de ${ingressos.length}` : 'Ingresso',
        linhas: [{ qtd: 1, nome: l.valorCents ? `${l.nome} · ${reais(l.valorCents)}` : l.nome, valorCents: l.valorCents ?? 0 }],
        totalCents: l.valorCents ?? 0,
        qrs: [{ texto: t.qr, legenda: t.codigo ?? '' }],
        rodape: 'Vale 1 pessoa · mostre na entrada',
      })
    }
  } catch (e) {
    erro.value = `${mensagemDoErro(e)} Toque em "Imprimir de novo".`
  } finally {
    imprimindo.value = false
    progressoDaImpressao.value = ''
  }
}

/* ---------------------------------------------------------------- devolver ingresso */
interface IngressoVendido { id: string; codigo: string; tipo: string; lote: string; pessoas: number; valorCents: number; em: string; forma: string; ponto: string; devolvido: boolean; caixaAberto: boolean }
/** devolver mexe no dinheiro: só caixa e gerente (o servidor confere de novo) */
const podeDevolver = computed(() => ['caixa', 'gerente'].includes(estado.value?.eu.nivel ?? ''))
const codigoDevolver = ref('')
const vendidosHoje = ref<IngressoVendido[]>([])
const aDevolver = ref<IngressoVendido | null>(null)
const motivo = ref('')
const MOTIVOS = ['Vendeu errado', 'Cliente desistiu', 'Pagamento não passou']
const devolvido = ref<{ valorCents: number; pessoas: number; aviso: string } | null>(null)
const nomeDaForma = (f: string) => FORMAS.find((x) => x[0] === f)?.[1] ?? f
const horaDe = (d: string) => new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Bahia', hour: '2-digit', minute: '2-digit' })
async function buscarVendidos(codigo = '') {
  carregando.value = true
  erro.value = ''
  try {
    vendidosHoje.value = (await chamar<any>('/api/comandas/ingressos-vendidos', { query: codigo ? { codigo } : {}, timeout: 15_000 })).ingressos
  } catch (e) { erro.value = mensagemDoErro(e) } finally { carregando.value = false }
}
function abrirDevolucao() {
  codigoDevolver.value = ''
  vendidosHoje.value = []
  aDevolver.value = null
  devolvido.value = null
  tela.value = 'devolver'
  buscarVendidos()
}
/** 6 números digitados: busca sozinho; achou um só, já abre a confirmação */
async function digitarCodigoDevolver(e: Event) {
  codigoDevolver.value = escreverNoCampo(e, (e.target as HTMLInputElement).value.replace(/\D/g, '').slice(0, 6))
  if (codigoDevolver.value.length !== 6) return
  const pedido = codigoDevolver.value
  await buscarVendidos(pedido)
  if (tela.value !== 'devolver' || codigoDevolver.value !== pedido || erro.value) return
  if (!vendidosHoje.value.length) { bip('erro'); erro.value = 'Código não encontrado nas vendas de hoje. Confira os 6 números.' }
  else if (vendidosHoje.value.length === 1) escolherIngresso(vendidosHoje.value[0]!)
}
function verTodos() { codigoDevolver.value = ''; buscarVendidos() }
function escolherIngresso(v: IngressoVendido) {
  erro.value = ''
  if (v.devolvido) { bip('erro'); erro.value = `O ingresso ${v.codigo} já foi devolvido.`; return }
  if (!v.caixaAberto) { erro.value = 'O caixa desta venda já foi fechado. Quem devolve agora é o financeiro, no painel.'; return }
  aDevolver.value = v
  motivo.value = ''
  tela.value = 'devolverConfirma'
}
async function devolverIngresso() {
  const v = aDevolver.value
  if (!v || !motivo.value || enviando.value) return
  enviando.value = true
  erro.value = ''
  try {
    devolvido.value = await chamar<any>('/api/comandas/devolver-ingresso', { method: 'POST', body: { ingressoId: v.id, motivo: motivo.value }, timeout: 25_000 })
    bip('ok')
    tela.value = 'devolvido'
  } catch (e) {
    bip('erro')
    erro.value = mensagemDoErro(e)
  } finally { enviando.value = false }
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
      <button type="button" data-acao="validar-ingresso" class="card flex min-h-[130px] w-full items-center gap-4 px-5 py-5 text-left transition active:scale-[0.99] active:bg-acao-claro" @click="resultado = null; liberadosAgora = 0; tela = 'validar'">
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
          <span class="block text-sm text-ink-600">Escolhe, recebe e já libera a entrada</span>
        </span>
      </button>
      <button v-if="podeDevolver" type="button" data-acao="devolver-ingresso" class="btn-secundario min-h-[56px] w-full text-lg" @click="abrirDevolucao">Devolver ingresso</button>
    </section>

    <!-- DEVOLVER INGRESSO: o código do papel (ou a lista de hoje) -->
    <section v-else-if="tela === 'devolver'" class="space-y-3" data-parte="devolver">
      <h1 class="titulo text-2xl font-bold">Devolver ingresso</h1>
      <label class="card block p-4"><span class="rotulo">Código do papel (6 números)</span>
        <input :value="codigoDevolver" class="campo text-center text-3xl font-bold tracking-widest" inputmode="numeric" maxlength="6" placeholder="000000" autocomplete="off" data-campo="codigo-devolver" @input="digitarCodigoDevolver"></label>
      <div class="flex items-baseline justify-between gap-3 pt-1">
        <p class="rotulo">{{ codigoDevolver.length === 6 ? 'Encontrado' : 'Ou toque no ingresso vendido hoje' }}</p>
        <button v-if="codigoDevolver.length === 6" type="button" class="text-sm font-semibold text-acao underline" @click="verTodos">Ver todos</button>
      </div>
      <p v-if="carregando" class="card p-6 text-center text-ink-600">Procurando…</p>
      <p v-else-if="!vendidosHoje.length && !erro" class="card p-6 text-center text-ink-700">Nenhum ingresso vendido nas maquininhas hoje.</p>
      <template v-else>
        <button v-for="v in vendidosHoje" :key="v.id" type="button" class="card flex w-full items-center justify-between gap-3 p-4 text-left active:bg-acao-claro" :class="v.devolvido ? 'opacity-60' : ''" :data-ingresso="v.codigo" @click="escolherIngresso(v)">
          <span class="min-w-0">
            <span class="block break-words text-lg font-bold leading-snug text-ink-900">{{ tipoCurto(v.tipo) }}</span>
            <span class="block text-sm text-ink-600">{{ horaDe(v.em) }} · {{ nomeDaForma(v.forma) }} · cód. {{ v.codigo }}</span>
            <span v-if="v.devolvido" class="block text-sm font-bold text-erro">Devolvido</span>
          </span>
          <span class="titulo shrink-0 whitespace-nowrap text-xl font-bold">{{ v.valorCents ? reais(v.valorCents) : 'Grátis' }}</span>
        </button>
      </template>
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" @click="inicio">Voltar</button>
    </section>

    <!-- DEVOLVER INGRESSO: motivo e confirmar -->
    <section v-else-if="tela === 'devolverConfirma' && aDevolver" class="space-y-3" data-parte="devolver-confirma">
      <div class="card p-4 text-center">
        <p class="titulo text-xl font-bold">Devolver este ingresso?</p>
        <p class="titulo mt-1 text-4xl font-bold text-erro">{{ aDevolver.valorCents ? reais(aDevolver.valorCents) : 'Grátis' }}</p>
        <p class="mt-1 font-semibold text-ink-900">{{ tipoCurto(aDevolver.tipo) }}<span v-if="aDevolver.pessoas > 1 && !/combo/i.test(aDevolver.tipo)"> · combo de {{ aDevolver.pessoas }} pessoas</span></p>
        <p class="text-sm text-ink-600">{{ horaDe(aDevolver.em) }} · {{ nomeDaForma(aDevolver.forma) }} · cód. {{ aDevolver.codigo }}</p>
        <p class="mt-1 text-sm text-ink-600">A entrada {{ aDevolver.pessoas > 1 ? 'das ' + aDevolver.pessoas + ' pessoas ' : '' }}deixa de valer.</p>
      </div>
      <div class="card space-y-2 p-4">
        <p class="rotulo">Motivo</p>
        <button v-for="m in MOTIVOS" :key="m" type="button" class="min-h-[48px] w-full text-lg" :class="motivo === m ? 'btn-primario' : 'btn-secundario'" :data-motivo="m" @click="motivo = m">{{ m }}</button>
      </div>
      <button type="button" class="btn-primario min-h-[64px] w-full text-lg" data-acao="confirmar-devolucao" :disabled="!motivo || enviando" @click="devolverIngresso">{{ enviando ? 'Devolvendo…' : !motivo ? 'Escolha o motivo' : aDevolver.valorCents ? `Devolver ${reais(aDevolver.valorCents)}` : 'Cancelar ingresso' }}</button>
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" :disabled="enviando" @click="erro = ''; tela = 'devolver'">Voltar</button>
    </section>

    <!-- DEVOLVER INGRESSO: feito, com o que fazer com o dinheiro -->
    <section v-else-if="tela === 'devolvido' && devolvido" class="space-y-4" data-parte="devolvido">
      <div class="card p-6 text-center">
        <p class="titulo text-2xl font-bold">Ingresso cancelado</p>
        <p class="faixa-aviso mt-4 text-lg font-bold" data-parte="como-devolver">{{ devolvido.aviso }}</p>
      </div>
      <button type="button" class="btn-primario min-h-[64px] w-full text-lg" @click="inicio">Concluir</button>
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
          <template v-for="g in grupos" :key="g.nome">
          <p class="titulo-bloco break-words pt-1 text-base font-bold uppercase tracking-wide text-ink-700" data-parte="lote">{{ g.nome }}</p>
          <div v-for="o in g.opcoes" :key="o.chave" class="card space-y-3 p-4" :data-opcao="o.chave" :data-especie="o.especie">
            <div>
              <div class="flex items-baseline justify-between gap-3">
                <p class="min-w-0 break-words text-lg font-bold leading-snug text-ink-900">{{ o.nome }}</p>
                <p class="shrink-0 whitespace-nowrap text-2xl font-bold" :class="o.precoCents === 0 ? 'text-ok' : 'text-acao'">{{ o.precoCents === 0 ? 'Grátis' : reais(o.precoCents) }}</p>
              </div>
              <p class="text-sm text-ink-700">{{ AJUDA[o.especie] }}</p>
              <p v-if="(o.especie === 'inteira' && o.siteCents !== null && o.siteCents !== o.precoCents) || !o.semLimite" class="text-sm text-ink-600">
                <span v-if="o.especie === 'inteira' && o.siteCents !== null && o.siteCents !== o.precoCents">No site {{ reais(o.siteCents) }}</span>
                <span v-if="o.especie === 'inteira' && o.siteCents !== null && o.siteCents !== o.precoCents && !o.semLimite"> · </span>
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
              <option v-for="m in motivosDaMeia" :key="m.id" :value="m.id">{{ m.nome }}</option>
            </select>
          </div>
          </template>
        </template>
      </template>
      <!-- o carrinho: o que já foi escolhido, antes de ir pro pagamento -->
      <div v-if="escolhidos.length" class="card space-y-1 p-4" data-parte="carrinho">
        <p class="rotulo">Carrinho</p>
        <div v-for="o in escolhidos" :key="o.chave" class="flex items-baseline justify-between gap-3">
          <p class="min-w-0 break-words text-ink-800"><b>{{ carrinho[o.chave] }}×</b> {{ o.nome }}</p>
          <p class="shrink-0 whitespace-nowrap font-semibold">{{ reais(o.precoCents * (carrinho[o.chave] ?? 0)) }}</p>
        </div>
        <div class="mt-1 flex items-baseline justify-between border-t border-linha pt-2">
          <p class="font-bold">Total · {{ qtdNoCarrinho }} {{ qtdNoCarrinho === 1 ? 'ingresso' : 'ingressos' }}</p>
          <p class="text-xl font-bold">{{ reais(totalDaCompra) }}</p>
        </div>
      </div>
      <div class="grid gap-3" :class="noAppDoTablet ? '' : 'grid-cols-2'">
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[64px] text-lg" @click="inicio">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] flex-col gap-0.5 px-2 text-lg leading-tight" data-acao="continuar-compra" :disabled="!escolhidos.length || meiaSemMotivo" @click="erro = ''; tela = 'comprador'">
          <span>Continuar</span>
          <span v-if="escolhidos.length" class="whitespace-nowrap text-base font-bold">{{ reais(totalDaCompra) }}</span>
        </button>
      </div>
      <p v-if="meiaSemMotivo" class="text-center text-sm text-erro">Escolha o motivo da meia-entrada.</p>
    </section>

    <!-- COMPRAR INGRESSO: o QR Code do Pix, até o dinheiro cair (ou voltar) -->
    <ComandaPixQr v-else-if="tela === 'comprador' && pixAberto" :ingresso="pixAberto.ingresso" :valor-cents="pixAberto.valorCents"
                  @pago="vendaPronta" @voltar="pixAberto = null" />

    <!-- COMPRAR INGRESSO: telefone (opcional) e pagamento -->
    <section v-else-if="tela === 'comprador'" class="space-y-4" data-parte="comprador">
      <h1 class="titulo text-2xl font-bold">Pagamento</h1>
      <div class="card space-y-1 p-4" data-parte="carrinho-resumo">
        <div class="flex items-center justify-between gap-3">
          <p class="rotulo">Carrinho</p>
          <button type="button" class="text-sm font-semibold text-acao underline" :disabled="enviando" @click="erro = ''; tela = 'comprar'">Alterar</button>
        </div>
        <div v-for="o in escolhidos" :key="o.chave" class="flex items-baseline justify-between gap-3">
          <p class="min-w-0 break-words text-ink-800"><b>{{ carrinho[o.chave] }}×</b> {{ o.nome }}<span v-if="o.meia && motivoDaMeia[o.chave]" class="text-sm text-ink-600"> ({{ catalogo?.motivos.find((m) => m.id === motivoDaMeia[o.chave])?.nome }})</span></p>
          <p class="shrink-0 whitespace-nowrap font-semibold">{{ reais(o.precoCents * (carrinho[o.chave] ?? 0)) }}</p>
        </div>
        <p v-if="escolhidos.some((o) => o.especie !== 'inteira')" class="pt-1 text-sm font-bold text-alerta">Meia e grátis: confira o documento antes de vender.</p>
      </div>
      <label class="card block p-5"><span class="rotulo">Telefone com DDD (opcional)</span>
        <input :value="telefone" class="campo text-lg" inputmode="tel" maxlength="15" placeholder="(77) 99999-0000" autocomplete="off" data-campo="telefone-venda" @input="digitarFone"></label>
      <div v-if="totalDaCompra === 0" class="card p-5 text-center" data-parte="sem-pagamento">
        <p class="text-lg font-bold text-ok">Tudo grátis: não precisa cobrar.</p>
      </div>
      <div v-else class="card space-y-3 p-5">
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
      <div class="grid gap-3" :class="noAppDoTablet ? '' : 'grid-cols-2'">
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[64px] text-lg" :disabled="enviando" @click="erro = ''; tela = 'comprar'">Voltar</button>
        <button type="button" class="btn-primario min-h-[64px] flex-col gap-0.5 px-2 text-lg leading-tight" data-acao="vender" :disabled="faltaNaCompra.length > 0 || enviando" @click="vender">
          <span>{{ enviando ? 'Vendendo…' : totalDaCompra === 0 ? 'Emitir grátis' : forma === 'pix' ? 'Mostrar o QR Code' : 'Vender' }}</span>
          <span v-if="!enviando && totalDaCompra > 0" class="whitespace-nowrap text-base font-bold">{{ reais(totalDaCompra) }}</span>
        </button>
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
        <p class="mt-1 text-base text-ink-700">{{ semEntrada(venda).length ? 'Entregue o papel com QR: ele é lido no dia do ingresso.' : 'Não precisa ler QR. Pode entregar o cartão.' }}</p>
        <p v-if="pessoasQueEntraram(venda)" class="mt-3 rounded-card bg-ok p-3 text-xl font-bold text-white" data-parte="ja-entrou">✓ {{ pessoasQueEntraram(venda) }} {{ pessoasQueEntraram(venda) === 1 ? 'pessoa pode entrar' : 'pessoas podem entrar' }}</p>
      </div>
      <button type="button" class="btn-primario min-h-[64px] w-full text-lg" data-acao="concluir-compra" :disabled="imprimindo" @click="inicio">{{ imprimindo ? 'Espere imprimir…' : 'Concluir' }}</button>
      <button v-if="mostrarImprimir()" type="button" class="btn-secundario min-h-[56px] w-full" :disabled="imprimindo" @click="imprimirIngressos">{{ imprimindo ? (progressoDaImpressao || 'Imprimindo…') : 'Imprimir de novo' }}</button>
    </section>

    <!-- VALIDAR INGRESSO -->
    <section v-else-if="tela === 'validar'" class="space-y-4">
      <div class="flex items-center justify-between gap-2">
        <h1 class="titulo text-2xl font-bold">Validar ingresso</h1>
        <span v-if="liberadosAgora" class="rounded-full bg-success-100 px-3 py-1 text-sm font-bold text-ok" data-parte="contador">{{ liberadosAgora }} {{ liberadosAgora === 1 ? 'entrou' : 'entraram' }}</span>
      </div>
      <!-- o resultado GRANDE, em cima da câmera (no celular o aviso por cima da imagem não aparece) -->
      <div v-if="resultado" :key="resultado.chave" class="rounded-card p-5 text-center text-white shadow-lg" :class="resultado.ok ? 'bg-ok' : 'bg-erro'" role="status" data-parte="resultado">
        <p class="titulo text-4xl font-bold">{{ resultado.ok ? '✓ PODE ENTRAR' : `✕ ${resultado.titulo.toUpperCase()}` }}</p>
        <p v-if="resultado.detalhe" class="mt-1 text-lg font-semibold">{{ resultado.detalhe }}</p>
        <p class="mt-1 text-sm opacity-90">{{ resultado.ok ? 'Pode ler o próximo' : 'Não deixe entrar. Chame o gerente se precisar.' }}</p>
      </div>
      <div v-else class="rounded-card border-2 border-dashed border-linha p-4 text-center text-ink-600">Aponte a câmera para o QR do ingresso</div>
      <p v-if="erroDoPapel" class="faixa-aviso text-sm" data-parte="erro-do-papel">{{ erroDoPapel }}</p>
      <LeitorCamera :pausada="enviando" :veredito="veredito" @ler="validar" />
      <div class="flex gap-2">
        <input v-model="codigo" class="campo min-w-0 flex-1 text-lg" placeholder="Ou digite o código" autocapitalize="characters" @keydown.enter.prevent="validar()">
        <button type="button" class="btn-primario min-h-[52px] px-5" :disabled="!codigo.trim() || enviando" @click="validar()">Validar</button>
      </div>
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" @click="inicio">Voltar</button>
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
      <div class="grid gap-3" :class="noAppDoTablet ? '' : 'grid-cols-2'">
        <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[64px] text-lg" @click="inicio">Voltar</button>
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
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" :disabled="enviando" @click="erro = ''; tela = 'dados'">Voltar</button>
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
      <button v-if="!noAppDoTablet" type="button" class="btn-secundario min-h-[56px] w-full" @click="inicio">Voltar ao início</button>
    </section>
  </div>
</template>
