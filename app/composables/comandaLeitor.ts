/**
 * O leitor de pulseira USB (055) — ele é um TECLADO: encostou a pulseira, ele digita o
 * número (ex.: 0110264695) e aperta Enter, tudo em poucos milissegundos.
 *
 * Esta escuta separa o leitor de uma pessoa digitando pela VELOCIDADE: o leitor manda cada
 * tecla em menos de ~50 ms; ninguém digita 10 números assim. Só vale a sequência rápida
 * terminada em Enter. Se o foco estava num campo (a busca, o nome do cliente), os números que
 * o leitor despejou ali são tirados de volta — a leitura não suja o que a pessoa escrevia.
 *
 * A mesma pulseira lida de novo em menos de 1 s é ignorada (encostou e tremeu).
 *
 * 20/12/2026 (dono: "tem vez que encosto e não acontece nada"): leitura que chegava com a tela
 * ocupada (enviando, carregando) era jogada fora calada. Agora ela fica guardada por alguns
 * segundos e é entregue assim que a tela libera.
 */
import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue'

export const GAP_DO_LEITOR_MS = 80
export const REPETICAO_MS = 1000
/** leitura feita com a tela ocupada vale por este tempo: libera dentro dele, ela é entregue */
export const GUARDADA_MS = 4000

export interface Tecla { tecla: string; em: number }

/** Decide, pelo histórico de teclas até o Enter, se foi o leitor. Puro, pra teste. */
export function leituraDoLeitor(teclas: Tecla[], enterEm: number): string | null {
  if (teclas.length < 6 || teclas.length > 24) return null
  if (enterEm - teclas[teclas.length - 1].em > GAP_DO_LEITOR_MS * 2) return null
  for (let i = 1; i < teclas.length; i++) {
    if (teclas[i].em - teclas[i - 1].em > GAP_DO_LEITOR_MS) return null
  }
  const uid = teclas.map((t) => t.tecla).join('')
  return /^[0-9A-Za-z]+$/.test(uid) ? uid : null
}

/**
 * O caractere da tecla. WebView antigo (Android 7) às vezes manda `key` "Unidentified";
 * aí vale o `code` (Digit5, Numpad5, KeyA) ou o `keyCode`.
 */
export function caractereDaTecla(e: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode'>): string | null {
  if (e.key && e.key.length === 1) return /[0-9A-Za-z]/.test(e.key) ? e.key : null
  const m = /^(?:Digit|Numpad)(\d)$|^Key([A-Z])$/.exec(e.code || '')
  if (m) return m[1] ?? m[2]!
  const k = e.keyCode
  if (k >= 48 && k <= 57) return String(k - 48)
  if (k >= 96 && k <= 105) return String(k - 96)
  if (k >= 65 && k <= 90) return String.fromCharCode(k)
  return null
}
const ehEnter = (e: KeyboardEvent) => e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter' || e.keyCode === 13

export function useLeitorDePulseira(aoLer: (uid: string) => void, ativo?: Ref<boolean>) {
  let teclas: Tecla[] = []
  let ultimo = { uid: '', em: 0 }
  let guardada: { uid: string; em: number } | null = null

  // a tela liberou: entrega a leitura que chegou enquanto estava ocupada (se ainda for recente)
  if (ativo) {
    watch(ativo, (livre) => {
      if (!livre || !guardada) return
      const g = guardada
      guardada = null
      if (Date.now() - g.em < GUARDADA_MS) entregar(g.uid)
    })
  }

  function tecla(e: KeyboardEvent) {
    const agora = performance.now()
    if (ehEnter(e)) {
      const uid = leituraDoLeitor(teclas, agora)
      const qtd = teclas.length
      teclas = []
      if (!uid) return
      e.preventDefault()
      e.stopPropagation()
      // o leitor digitou dentro de um campo: devolve o campo como estava
      const alvo = e.target as HTMLInputElement | null
      if (alvo && (alvo.tagName === 'INPUT' || alvo.tagName === 'TEXTAREA') && typeof alvo.value === 'string'
        && alvo.value.endsWith(uid)) {
        alvo.value = alvo.value.slice(0, alvo.value.length - qtd)
        alvo.dispatchEvent(new Event('input', { bubbles: true }))
      }
      receber(uid)
      return
    }
    const c = caractereDaTecla(e)
    if (!c) { if (e.key !== 'Shift') teclas = []; return }
    const anterior = teclas[teclas.length - 1]
    if (anterior && agora - anterior.em > GAP_DO_LEITOR_MS) teclas = []
    teclas.push({ tecla: c, em: agora })
    if (teclas.length > 30) teclas = teclas.slice(-30)
  }

  /** tela ocupada: guarda (a última vale); livre: entrega */
  function receber(uid: string) {
    if (ativo && !ativo.value) { guardada = { uid, em: Date.now() }; return }
    entregar(uid)
  }
  /** a mesma pulseira em menos de 1 s não conta de novo, venha do leitor USB ou do NFC do tablet */
  function entregar(uid: string) {
    const now = Date.now()
    if (uid === ultimo.uid && now - ultimo.em < REPETICAO_MS) return
    ultimo = { uid, em: now }
    aoLer(uid)
  }
  // o NFC do próprio tablet (app Android, `app-tablet/src/nfc.ts`) avisa por evento, já no
  // mesmo formato do leitor USB
  function porEvento(e: Event) {
    const uid = String((e as CustomEvent<{ uid?: string }>).detail?.uid ?? '')
    if (/^[0-9A-Za-z]{4,24}$/.test(uid)) receber(uid)
  }

  onMounted(() => {
    window.addEventListener('keydown', tecla, true)
    window.addEventListener(EVENTO_DA_PULSEIRA, porEvento)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', tecla, true)
    window.removeEventListener(EVENTO_DA_PULSEIRA, porEvento)
  })
}

/** Evento que entrega uma pulseira lida por outro caminho que não o teclado (NFC do tablet). */
export const EVENTO_DA_PULSEIRA = 'comanda:pulseira'

/* ------------------------------------------------------------------ bip e vibração */

let audio: AudioContext | null = null

/** Bip curto = deu certo; dois bips graves = erro. O atendente não precisa olhar a tela. */
export function bip(tipo: 'ok' | 'erro' = 'ok') {
  try {
    audio = audio ?? new (window.AudioContext || (window as any).webkitAudioContext)()
    const tocar = (freq: number, ini: number, dur: number) => {
      const o = audio!.createOscillator()
      const g = audio!.createGain()
      o.frequency.value = freq
      o.type = 'square'
      g.gain.setValueAtTime(0.06, audio!.currentTime + ini)
      g.gain.exponentialRampToValueAtTime(0.0001, audio!.currentTime + ini + dur)
      o.connect(g).connect(audio!.destination)
      o.start(audio!.currentTime + ini)
      o.stop(audio!.currentTime + ini + dur)
    }
    if (tipo === 'ok') tocar(1760, 0, 0.09)
    else { tocar(330, 0, 0.14); tocar(260, 0.18, 0.2) }
    navigator.vibrate?.(tipo === 'ok' ? 60 : [120, 80, 120])
  } catch { /* sem som: a tela continua dizendo */ }
}
