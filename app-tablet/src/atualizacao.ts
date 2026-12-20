/**
 * Atualização sozinha das telas do app, à distância (pedido do dono, 15/12/2026).
 *
 * A cada publicação do site, o build gera um pacote novo das telas em
 * `<site>/comandas-app/versao.json` (ver `scripts/empacotar-app-comandas.mjs`). A maquininha
 * confere isso ao abrir, ao voltar para a frente e a cada 5 minutos; se mudou, baixa em segundo
 * plano e só troca quando está PARADA no menu, com internet e sem pedido na fila. A troca é uma
 * recarga de ~2 s; a fila e o pareamento ficam (moram no localStorage, que não muda).
 *
 * Segurança da troca (plugin @capgo/capacitor-updater, modo manual, sem servidor de terceiros):
 *  - o pacote só vale se o sha256 bater com o `checksum` do versao.json;
 *  - se as telas novas não chegarem a avisar "estou de pé" (`notifyAppReady`, chamado quando o
 *    menu monta) em 15 s, o próprio plugin volta para a versão anterior sozinho;
 *  - telas que exigem uma parte nativa nova (`apkMinimo`) não vão para APK antigo.
 * O que muda o lado Android (leitor NFC, plugin novo) pede APK novo: o `apk` do versao.json diz
 * qual é o mais novo, e do 1.21 em diante a própria maquininha baixa e abre o instalador.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { CapacitorUpdater } from '@capgo/capacitor-updater'
import { ENDERECO_DO_SISTEMA } from './nuxt'

const MINUTOS_ENTRE_CONFERENCIAS = 5

/** versão das telas que esta maquininha roda (o hash gravado no pacote) */
export const versaoDasTelas = ref('')
/** versão baixada esperando a maquininha ficar parada no menu */
export const atualizacaoPronta = ref(false)
/** versão do APK instalado ("1.19"); vazio no navegador */
export const versaoDoApk = ref('')
/** deixa as versões onde o `chamar` (composables/comandaOffline) lê, pro painel saber quem é quem */
function avisarVersao() {
  ;(globalThis as any).__versaoDoApp = { telas: versaoDasTelas.value, apk: versaoDoApk.value }
}

/**
 * APK mais novo publicado, quando o desta maquininha é mais velho ("1.21"); vazio se está em dia.
 * O menu mostra "Atualizar o app": do APK 1.21 em diante baixa pelo Wi-Fi e abre o instalador
 * (um toque em Instalar, exigência do Android); nos mais velhos, avisa para instalar pelo navegador.
 */
export const apkNovo = ref('')
let enderecoApkNovo = ''
let atualizador: any = null
/** o APK instalado já sabe se atualizar sozinho (plugin Atualizador, 1.21+)? */
export const apkSeAtualiza = ref(false)
export const instalandoApk = ref(false)
export const erroApk = ref('')

export async function instalarApkNovo() {
  if (!enderecoApkNovo || instalandoApk.value) return
  erroApk.value = ''
  instalandoApk.value = true
  try {
    const p = atualizador ??= registerPlugin<any>('Atualizador')
    await p.instalar({ url: enderecoApkNovo })
  } catch (e: any) {
    erroApk.value = String(e?.message ?? e ?? 'Não deu para atualizar agora.')
  } finally {
    instalandoApk.value = false
  }
}

let pronto: { id: string; versao: string } | null = null
let conferindo: Promise<void> | null = null
let falhouAUltima = false
let podeTrocar: () => boolean = () => false

/** "1.17" ≥ "1.9"? (por partes, como número) */
function versaoApkAtende(atual: string, minimo: string) {
  const a = atual.split('.').map(Number)
  const m = minimo.split('.').map(Number)
  for (let i = 0; i < Math.max(a.length, m.length); i++) {
    const x = a[i] || 0
    const y = m[i] || 0
    if (x !== y) return x > y
  }
  return true
}

async function lerVersaoLocal() {
  try {
    const r = await fetch(`./versao-telas.json?t=${Date.now()}`)
    versaoDasTelas.value = String((await r.json())?.versao ?? '')
  } catch { versaoDasTelas.value = '' }
  avisarVersao()
}

function conferir(): Promise<void> {
  if (pronto) return Promise.resolve()
  return conferindo ??= conferirDeVerdade().finally(() => { conferindo = null })
}

async function conferirDeVerdade() {
  falhouAUltima = false
  try {
    const r = await fetch(`${ENDERECO_DO_SISTEMA}/comandas-app/versao.json?t=${Date.now()}`)
    if (!r.ok) { falhouAUltima = true; return }
    const v = await r.json() as { versao?: string; arquivo?: string; checksum?: string; apkMinimo?: string; apk?: { versao?: string; url?: string } }
    const { version: apk } = await CapacitorUpdater.getBuiltinVersion()
    // APK novo publicado? (vale mesmo quando as telas não mudaram)
    const novo = String(v?.apk?.versao ?? '')
    if (novo && v.apk?.url && !versaoApkAtende(apk, novo)) {
      apkNovo.value = novo
      enderecoApkNovo = v.apk.url
    } else {
      apkNovo.value = ''
    }
    if (!v?.versao || !v.arquivo || !v.checksum || v.versao === versaoDasTelas.value) return
    if (!versaoApkAtende(apk, String(v.apkMinimo ?? '0'))) return
    // já baixada antes (ex.: o app fechou antes de trocar)? usa a que está guardada
    const { bundles } = await CapacitorUpdater.list()
    const guardada = bundles.find(b => b.version === v.versao && b.status !== 'error')
    const bundle = guardada ?? await CapacitorUpdater.download({
      url: `${ENDERECO_DO_SISTEMA}/comandas-app/${v.arquivo}`,
      version: v.versao,
      checksum: v.checksum,
    })
    pronto = { id: bundle.id, versao: v.versao }
    atualizacaoPronta.value = true
    tentarTrocar()
  } catch (e) {
    falhouAUltima = true
    console.warn('[atualizacao] não conferiu agora', e)
  }
}

/**
 * Puxou a tela do menu pra baixo (pedido do dono, 20/12/2026: "sempre que eu descer a tela, ela
 * dá uma recarregada e vê se está na versão mais atualizada"). Confere NA HORA; tendo versão
 * nova, já troca (o menu está parado). Devolve o que dizer na tela.
 */
export async function conferirAgora(): Promise<'nova' | 'em-dia' | 'erro'> {
  if (!Capacitor.isNativePlatform()) return 'em-dia'
  await conferir()
  if (pronto) { tentarTrocar(); return 'nova' }
  return falhouAUltima ? 'erro' : 'em-dia'
}

function tentarTrocar() {
  if (!pronto || !podeTrocar()) return
  const id = pronto.id
  pronto = null
  CapacitorUpdater.set({ id }).catch((e) => {
    console.warn('[atualizacao] não trocou', e)
    atualizacaoPronta.value = false
  })
}

/**
 * Liga a atualização sozinha. `podeTrocarAgora` diz quando a maquininha está parada (menu,
 * internet, fila vazia). Chamar quando o menu já montou: é isso que confirma que as telas
 * novas funcionam.
 */
export async function ligarAtualizacao(podeTrocarAgora: () => boolean) {
  if (!Capacitor.isNativePlatform()) return
  podeTrocar = podeTrocarAgora
  CapacitorUpdater.notifyAppReady().catch(() => {})
  CapacitorUpdater.getBuiltinVersion().then((v) => { versaoDoApk.value = v.version; avisarVersao() }).catch(() => {})
  apkSeAtualiza.value = Capacitor.isPluginAvailable('Atualizador')
  await lerVersaoLocal()
  conferir()
  setInterval(conferir, MINUTOS_ENTRE_CONFERENCIAS * 60_000)
  // pronta e esperando: confere a cada 15 s se já dá para trocar
  setInterval(tentarTrocar, 15_000)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) conferir() })
  // voltou o Wi-Fi: confere na hora (o dono, 19/12: "na hora que conectar no Wi-Fi, atualiza")
  window.addEventListener('online', () => { setTimeout(conferir, 3_000) })
}
