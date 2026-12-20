/**
 * O tablet da comanda trabalhando SEM internet (055).
 *
 * Com rede, o tablet guarda a cada poucos segundos uma cópia do que precisa (cardápio,
 * pontos, e as contas abertas com a pulseira de cada uma). Sem rede, ele usa essa cópia:
 * lê a pulseira, mostra o nome do cliente e o total APROXIMADO, e o pedido vai pra uma FILA
 * guardada no próprio tablet (localStorage: sobrevive a recarregar, travar, acabar a bateria).
 *
 * Quando a rede volta, a fila sobe sozinha, na ordem em que foi feita. Cada pedido leva um
 * `idLocal` criado aqui: o servidor grava cada um UMA vez, por mais que o tablet reenvie.
 * Pedido só sai da fila quando o servidor responde que gravou (ou que já tinha gravado).
 *
 * Abrir conta precisa de rede (é a confirmação do contato que segura a cobrança).
 */
import { ref } from 'vue'

const CHAVE_ESTADO = 'dt_comanda_estado'
const CHAVE_FILA = 'dt_comanda_fila'
const CHAVE_APARELHO = 'dt_comanda_aparelho'
const CHAVE_PROBLEMAS = 'dt_comanda_problemas'

export interface ItemDoCardapio { id: string; categoriaId: string; nome: string; icone?: string | null; foto?: string | null; precoCents: number; maior18: boolean; esgotado: boolean; porPeso?: boolean; taraGramas?: number }
export interface ContaGuardada { id: string; numero: number; nome: string; responsavelNome: string; limiteCents: number; menorDeIdade: boolean; totalCents: number; pulseira: string | null }
export interface EstadoDoTablet {
  agora: string
  /** `vendeIngresso`: esta maquininha mostra "Comprar ingresso" (marcada no painel, 065) */
  eu: { nome: string; nivel: 'abertura' | 'balcao' | 'atendente' | 'caixa' | 'gerente'; master: boolean; pontoFixo?: boolean; vendeIngresso?: boolean }
  config: { ativo: boolean; limitePadraoCents: number; atendenteFechaConta: boolean; minutosParaDesfazer: number; avisoContaAltaCents: number; exigeCodigoWhatsapp: boolean; acrescimoPresencialCents?: number }
  pontos: { id: string; nome: string; categorias: string[] | null }[]
  categorias: { id: string; nome: string; icone?: string | null }[]
  itens: ItemDoCardapio[]
  contas: ContaGuardada[]
}

export interface PedidoNaFila {
  pedido: {
    idLocal: string; uid?: string | null; comandaId?: string | null; itens: { itemId: string; quantidade: number }[]
    mesa?: string | null; cliente?: string | null; observacao?: string | null; pontoId?: string | null; feitoEm: string; semInternet: true
  }
  nome: string
  valorCents: number
  resumo: string
  tentativas: number
}

export interface ProblemaDaFila { pedido: PedidoNaFila; mensagem: string; em: string }

function ler<T>(chave: string, padrao: T): T {
  try {
    const t = localStorage.getItem(chave)
    return t ? (JSON.parse(t) as T) : padrao
  } catch { return padrao }
}
function gravar(chave: string, v: unknown) {
  try { localStorage.setItem(chave, JSON.stringify(v)) } catch { /* cheio: a tela avisa pela fila */ }
}

/** Identidade deste tablet (vai no cabeçalho `x-aparelho` e no `idLocal`). */
export function aparelho(): string {
  let a = ''
  try { a = localStorage.getItem(CHAVE_APARELHO) ?? '' } catch { /* modo anônimo */ }
  if (!a) {
    a = 'tab-' + Math.random().toString(36).slice(2, 8)
    try { localStorage.setItem(CHAVE_APARELHO, a) } catch { /* segue sem gravar */ }
  }
  return a
}

/**
 * O segredo da maquininha pareada (062, sem login). Ela recebe no cadastro e manda em toda
 * chamada (`x-maquininha`); quem diz o que ela pode fazer é o gerente, no painel.
 */
const CHAVE_MAQUININHA = 'cp_maquininha_segredo'
export function segredoDaMaquininha(): string {
  try { return localStorage.getItem(CHAVE_MAQUININHA) ?? '' } catch { return '' }
}
export function guardarSegredoDaMaquininha(segredo: string | null) {
  try { segredo ? localStorage.setItem(CHAVE_MAQUININHA, segredo) : localStorage.removeItem(CHAVE_MAQUININHA) } catch { /* sem storage */ }
}

export function novoIdLocal(): string {
  const r = crypto?.getRandomValues ? Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('') : Math.random().toString(16).slice(2, 14)
  return `${aparelho()}-${Date.now().toString(36)}-${r}`
}

export const estadoGuardado = () => ler<EstadoDoTablet | null>(CHAVE_ESTADO, null)
export const guardarEstado = (e: EstadoDoTablet) => gravar(CHAVE_ESTADO, e)
export const filaDoTablet = () => ler<PedidoNaFila[]>(CHAVE_FILA, [])
export const problemasDaFila = () => ler<ProblemaDaFila[]>(CHAVE_PROBLEMAS, [])

export function enfileirar(p: PedidoNaFila) {
  const fila = filaDoTablet()
  if (!fila.some((f) => f.pedido.idLocal === p.pedido.idLocal)) fila.push(p)
  gravar(CHAVE_FILA, fila)
}

export function descartarProblema(idLocal: string) {
  gravar(CHAVE_PROBLEMAS, problemasDaFila().filter((p) => p.pedido.pedido.idLocal !== idLocal))
}

/** A conta (da cópia guardada) a que a pulseira aponta — o que se mostra sem internet. */
export function contaDaPulseiraGuardada(uid: string): ContaGuardada | null {
  const e = estadoGuardado()
  return e?.contas.find((c) => c.pulseira === uid) ?? null
}

/*
 * Local escolhido SOZINHO (auditoria 19/12): com um local só cadastrado, a maquininha marca ele
 * sem perguntar. Quando o dono cadastra mais locais, essa escolha automática é esquecida e a
 * maquininha pede pra escolher — senão as 10 continuariam vendendo no primeiro local, calado.
 */
const CHAVE_PONTO = 'dt_comanda_ponto'
const CHAVE_PONTO_AUTOMATICO = 'dt_comanda_ponto_auto'
export function marcarLocalAutomatico(id: string) {
  try { localStorage.setItem(CHAVE_PONTO, id); localStorage.setItem(CHAVE_PONTO_AUTOMATICO, id) } catch { /* sem storage */ }
}
export function esquecerLocalAutomatico() {
  try { localStorage.removeItem(CHAVE_PONTO_AUTOMATICO) } catch { /* sem storage */ }
}
/** devolve true se a escolha automática foi desfeita (agora há mais de um local) */
export function conferirLocalAutomatico(quantosLocais: number): boolean {
  try {
    const auto = localStorage.getItem(CHAVE_PONTO_AUTOMATICO)
    if (!auto || quantosLocais <= 1) return false
    localStorage.removeItem(CHAVE_PONTO_AUTOMATICO)
    if (localStorage.getItem(CHAVE_PONTO) === auto) { localStorage.setItem(CHAVE_PONTO, ''); return true }
  } catch { /* sem storage */ }
  return false
}

/** Local escolhido + versões (telas e APK) que a maquininha manda a cada chamada. */
function identificacaoDaMaquininha(): Record<string, string> {
  const h: Record<string, string> = {}
  try {
    const ponto = localStorage.getItem('dt_comanda_ponto') ?? ''
    if (/^[0-9a-f-]{36}$/i.test(ponto)) h['x-ponto'] = ponto
  } catch { /* sem storage */ }
  const v = (globalThis as any).__versaoDoApp as { telas?: string; apk?: string } | undefined
  if (v?.telas && /^[\w.-]{1,40}$/.test(v.telas)) h['x-versao-telas'] = v.telas
  if (v?.apk && /^[\w.-]{1,20}$/.test(v.apk)) h['x-versao-apk'] = v.apk
  return h
}

/** `$fetch` com a identidade do tablet e um tempo máximo (rede ruim ≠ rede ausente). */
export function chamar<T>(url: string, opcoes: Record<string, any> = {}): Promise<T> {
  // Sem rede nenhuma (Wi-Fi e chip desligados ou fora de área): falha NA HORA, sem esperar o
  // tempo máximo — o pedido vai direto pra fila (19/12/2026, dono: "funcionar perfeitamente sem
  // internet"). Wi-Fi ligado mas sem internet ainda depende do tempo máximo.
  if (semRedeNenhuma()) {
    online.value = false
    return Promise.reject(Object.assign(new Error('Sem internet'), { name: 'FetchError' }))
  }
  const inicio = Date.now()
  const pedido = $fetch<T>(url, {
    timeout: 8000,
    retry: 0,
    ...opcoes,
    headers: {
      'x-aparelho': aparelho(),
      // o app do tablet tem sessão longa (1 ano, ver `server/utils/sessao.ts`)
      ...(noAppDoTablet.value ? { 'x-app-comandas': 'tablet' } : {}),
      ...(noAppDoTablet.value && segredoDaMaquininha() ? { 'x-maquininha': segredoDaMaquininha() } : {}),
      // o painel mostra em que local cada maquininha está e que versão roda (19/12, dono:
      // "identificar todas as maquininhas")
      ...(noAppDoTablet.value ? identificacaoDaMaquininha() : {}),
      ...(opcoes.headers ?? {}),
    },
  }) as Promise<T>
  // tempo da resposta, mostrado no Menu da maquininha (20/12, dono: "está demorando para ler")
  pedido.then(() => { tempoDaInternet.value = Date.now() - inicio }, () => {})
  return pedido
}

/** Foi falta de rede (e não uma recusa do servidor)? Aí o pedido vai pra fila. */
export function ehFaltaDeRede(e: any): boolean {
  const status = Number(e?.statusCode ?? e?.status ?? e?.response?.status ?? 0)
  return !status || status >= 502 || e?.name === 'FetchError' && !e?.response
}

export function mensagemDoErro(e: any, padrao = 'Não deu certo. Tente de novo.'): string {
  const doServidor = e?.data?.statusMessage || e?.data?.message || e?.statusMessage
  if (doServidor) return doServidor
  // na maquininha, sem internet: diz o que fazer em vez de "não deu certo"
  if (noAppDoTablet.value && ehFaltaDeRede(e)) return SEM_INTERNET
  return padrao
}

export const SEM_INTERNET = 'Sem internet agora. Esta tela precisa de internet. Lançar pedido e Balança continuam funcionando sem.'

/** o aparelho diz que não tem rede nenhuma (o Android avisa a página na hora) */
export function semRedeNenhuma(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/* ------------------------------------------------------------------ sincronia */

export const online = ref(true)
/** quanto a última resposta do sistema levou, em ms (0 = ainda nenhuma) */
export const tempoDaInternet = ref(0)

/*
 * "Sem internet" só depois de 2 falhas SEGUIDAS (20/12/2026, dono: "toda hora aparece sem
 * internet"). Uma resposta perdida no Wi-Fi do parque virava "Sem internet" na hora e, com isso,
 * a pulseira deixava de usar a cópia rápida das contas e ficava mais lenta. Agora a primeira
 * falha tenta de novo em 1,5 s; só a segunda seguida (ou o Android dizendo que caiu) troca o aviso.
 */
const FALHAS_PARA_SEM_INTERNET = 2
let falhasSeguidas = 0
export function falhouARede() {
  falhasSeguidas++
  if (semRedeNenhuma() || falhasSeguidas >= FALHAS_PARA_SEM_INTERNET) online.value = false
}
function redeRespondeu() {
  falhasSeguidas = 0
  online.value = true
}
// a rede caiu ou voltou: o aviso do topo muda na hora (a sincronia de 6 s confirma e envia a fila)
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => { online.value = false })
  window.addEventListener('online', () => { sincronizar().catch(() => {}) })
}
export const pendentes = ref(0)
export const problemas = ref(0)
export const ultimaSincronia = ref<string | null>(null)
/** a última cópia boa do estado (da rede ou, sem rede, a guardada no tablet) */
export const estado = ref<EstadoDoTablet | null>(null)
/** a tela pede a largura toda (cardápio): a faixa de cima acompanha; nas outras fica no meio, alinhada */
export const faixaLarga = ref(false)
/**
 * As telas estão rodando no app Android do tablet (`app-tablet/`), não no painel do site: lá não
 * existe `/admin` nem `/entrar` (o app tem o login dele, com o e-mail e a senha do sistema).
 */
export const noAppDoTablet = ref(false)
let rodando = false

const PEDIDOS_POR_LOTE = 5
const TENTATIVAS_ANTES_DE_PROBLEMA = 5
const CHAVE_DESFEITOS = 'dt_comanda_desfeitos'

/**
 * "Desfazer" de pedido que estava na fila (auditoria 19/12): tirar da fila do tablet não basta,
 * porque ele pode já ter chegado ao servidor (resposta que demorou, ou a fila subindo naquele
 * instante). O pedido entra nesta lista e a sincronia pede o cancelamento no servidor; se o
 * servidor nunca recebeu, responde "não encontrado" e sai da lista.
 */
export function desfazerDaFila(idLocal: string): boolean {
  const fila = filaDoTablet()
  const resta = fila.filter((f) => f.pedido.idLocal !== idLocal)
  if (resta.length === fila.length) return false
  gravar(CHAVE_FILA, resta)
  marcarParaDesfazer(idLocal)
  pendentes.value = resta.length
  return true
}
export function marcarParaDesfazer(idLocal: string) {
  const lista = ler<{ idLocal: string; em: string }[]>(CHAVE_DESFEITOS, [])
  if (!lista.some((d) => d.idLocal === idLocal)) gravar(CHAVE_DESFEITOS, [...lista, { idLocal, em: new Date().toISOString() }])
}
async function cancelarOsDesfeitos() {
  for (const d of ler<{ idLocal: string; em: string }[]>(CHAVE_DESFEITOS, [])) {
    try {
      await chamar(`/api/comandas/pedidos/${encodeURIComponent(d.idLocal)}/desfazer`, { method: 'POST', body: { motivo: 'desfeito no tablet antes de subir' } })
    } catch (e: any) {
      if (ehFaltaDeRede(e)) throw e
      const codigo = e?.data?.data?.codigo ?? e?.data?.codigo
      // "não encontrado" logo depois: o pedido pode ainda estar chegando (resposta lenta) —
      // tenta de novo nas próximas sincronias por 2 minutos antes de dar como nunca enviado
      if (codigo === 'pedido' && Date.now() - new Date(d.em).getTime() < 120_000) continue
      // qualquer recusa que não seja "não chegou" / "já desfeito" (ex.: passou do prazo e pede
      // gerente) vira problema na tela, pro gerente cancelar no painel
      if (codigo !== 'pedido' && codigo !== 'ja_desfeito') {
        gravar(CHAVE_PROBLEMAS, [...problemasDaFila(), {
          pedido: { pedido: { idLocal: d.idLocal, itens: [], feitoEm: d.em, semInternet: true }, nome: '', valorCents: 0, resumo: 'Pedido desfeito no tablet', tentativas: 0 },
          mensagem: `O pedido foi desfeito no tablet, mas o servidor já tinha recebido. Peça ao gerente para cancelar no painel. (${mensagemDoErro(e)})`,
          em: new Date().toISOString(),
        } satisfies ProblemaDaFila])
      }
    }
    gravar(CHAVE_DESFEITOS, ler<{ idLocal: string }[]>(CHAVE_DESFEITOS, []).filter((x) => x.idLocal !== d.idLocal))
  }
}

/** Manda de novo um pedido com problema (ex.: o gerente reabriu a conta). */
export function reenviarProblema(idLocal: string) {
  const p = problemasDaFila().find((x) => x.pedido.pedido.idLocal === idLocal)
  if (!p) return
  descartarProblema(idLocal)
  enfileirar({ ...p.pedido, tentativas: 0 })
  pendentes.value = filaDoTablet().length
  problemas.value = problemasDaFila().length
}

/**
 * Sobe a fila (se houver) e baixa a cópia nova. Chamado a cada poucos segundos pelo layout.
 * Devolve o estado novo, ou `null` se não houve rede.
 */
export async function sincronizar(): Promise<EstadoDoTablet | null> {
  if (rodando) return null
  rodando = true
  try {
    // Sobe em LOTES pequenos (auditoria 19/12): a fila inteira num POST só passava do tempo
    // máximo depois de uma queda longa (cada pedido ~1 s no servidor), o app achava que era falta
    // de rede e a fila nunca saía. Cada lote que volta já sai da fila, então nada se repete.
    for (let volta = 0; volta < 40; volta++) {
      const fila = filaDoTablet().slice(0, PEDIDOS_POR_LOTE)
      if (!fila.length) break
      const r = await chamar<{ resultados: any[] }>('/api/comandas/pedidos', { method: 'POST', body: { pedidos: fila.map((f) => f.pedido) }, timeout: 30_000 })
      const porId = new Map(r.resultados.map((x) => [x.idLocal, x]))
      // Relê a fila DEPOIS da resposta: enquanto o POST esperava, o atendente pode ter guardado
      // pedido novo — gravar a cópia antiga apagaria esse pedido. Só sai da fila quem teve resposta.
      const enviados = new Set(fila.map((f) => f.pedido.idLocal))
      const restam: PedidoNaFila[] = []
      const recusados: ProblemaDaFila[] = []
      let algumSaiu = false
      for (const f of filaDoTablet()) {
        const res = porId.get(f.pedido.idLocal)
        if (res?.ok) { algumSaiu = true; continue }
        // erro passageiro do servidor (banco ocupado, reinício): fica na fila e tenta de novo;
        // só depois de muitas tentativas vira problema (nunca some calado)
        if (res && !res.ok && res.codigo === 'erro' && f.tentativas + 1 < TENTATIVAS_ANTES_DE_PROBLEMA) {
          restam.push({ ...f, tentativas: f.tentativas + 1 })
          continue
        }
        if (res && !res.ok) {
          // o servidor RECUSOU (não é falta de rede): sai da fila e vai pra lista de problemas,
          // que a tela mostra até alguém reenviar ou descartar
          recusados.push({ pedido: f, mensagem: res.mensagem, em: new Date().toISOString() })
          algumSaiu = true
          continue
        }
        restam.push(enviados.has(f.pedido.idLocal) ? { ...f, tentativas: f.tentativas + 1 } : f)
      }
      gravar(CHAVE_FILA, restam)
      if (recusados.length) gravar(CHAVE_PROBLEMAS, [...problemasDaFila(), ...recusados])
      pendentes.value = restam.length
      if (!algumSaiu) break // só sobrou o que está esperando nova tentativa
    }
    await cancelarOsDesfeitos()
    const novo = await chamar<EstadoDoTablet>('/api/comandas/estado', { query: { pendentes: filaDoTablet().length } })
    guardarEstado(novo)
    estado.value = novo
    redeRespondeu()
    ultimaSincronia.value = new Date().toISOString()
    return novo
  } catch (e: any) {
    if (ehFaltaDeRede(e)) {
      falhouARede()
      estado.value = estado.value ?? estadoGuardado()
      // primeira falha: confere de novo logo, sem esperar a próxima volta de 6 s
      if (online.value && typeof window !== 'undefined') setTimeout(() => { sincronizar().catch(() => {}) }, 1500)
    } else throw e
    return null
  } finally {
    pendentes.value = filaDoTablet().length
    problemas.value = problemasDaFila().length
    rodando = false
  }
}
