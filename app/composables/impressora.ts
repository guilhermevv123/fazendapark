/**
 * Via de consumo impressa na maquininha (19/12/2026, pedido do dono).
 *
 * Sem o SDK da Gertec: o APK 1.19 traz o plugin nativo `Impressora`, que manda o HTML da via pro
 * serviço de impressão do próprio Android (bobina de 58 mm). Aqui só se monta o HTML e se chama o
 * plugin pelo `window.Capacitor` (o site não depende do pacote do Capacitor).
 *
 * Fora do APK, ou num APK antigo (sem o plugin), o botão Imprimir não aparece.
 */
import { reais } from '~/composables/formato'

function plugin(): any | null {
  const cap = (globalThis as any).Capacitor
  if (!cap?.isNativePlatform?.() || !cap.isPluginAvailable?.('Impressora')) return null
  return cap.registerPlugin ? cap.registerPlugin('Impressora') : cap.Plugins?.Impressora ?? null
}

/** a maquininha consegue imprimir (APK 1.19 ou mais novo) */
export function podeImprimir(): boolean {
  if (typeof window === 'undefined') return false
  try { return !!plugin() } catch { return false }
}

export interface LinhaDaVia { qtd: number; nome: string; valorCents: number }
export interface Via {
  titulo: string
  conta?: number | null
  cliente?: string | null
  quando?: string | null
  linhas: LinhaDaVia[]
  /** linhas de baixo: Desconto, Já pago, Troco… */
  extras?: { rotulo: string; valorCents: number }[]
  totalRotulo?: string
  totalCents: number
  rodape?: string
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const agora = (d?: string | null) => new Date(d ?? Date.now()).toLocaleString('pt-BR', { timeZone: 'America/Bahia', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** HTML da via, em preto, letra grande, pra bobina de 58 mm */
export function htmlDaVia(v: Via): string {
  const linhas = v.linhas.map((l) => `<tr><td>${l.qtd}x ${esc(l.nome)}</td><td class="v">${reais(l.valorCents)}</td></tr>`).join('')
  const extras = (v.extras ?? []).map((e) => `<tr><td>${esc(e.rotulo)}</td><td class="v">${reais(e.valorCents)}</td></tr>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:58mm auto;margin:2mm}
*{box-sizing:border-box}body{margin:0;width:54mm;font-family:monospace,sans-serif;font-size:11pt;color:#000}
h1{font-size:13pt;text-align:center;margin:0 0 1mm}h2{font-size:11pt;text-align:center;margin:0 0 2mm;font-weight:normal}
p{margin:0 0 1mm}table{width:100%;border-collapse:collapse}td{padding:.6mm 0;vertical-align:top}.v{text-align:right;white-space:nowrap;padding-left:2mm}
hr{border:0;border-top:1px dashed #000;margin:2mm 0}.t td{font-size:13pt;font-weight:bold}.c{text-align:center}
</style></head><body>
<h1>Conquista Park</h1><h2>${esc(v.titulo)}</h2>
${v.conta ? `<p>Conta nº ${esc(v.conta)}</p>` : ''}${v.cliente ? `<p>${esc(v.cliente)}</p>` : ''}<p>${agora(v.quando)}</p>
<hr><table>${linhas || '<tr><td>Nenhum item</td></tr>'}</table><hr>
${extras ? `<table>${extras}</table>` : ''}
<table class="t"><tr><td>${esc(v.totalRotulo ?? 'Total')}</td><td class="v">${reais(v.totalCents)}</td></tr></table>
<hr><p class="c">${esc(v.rodape ?? 'Obrigado pela visita!')}</p>
</body></html>`
}

/** manda pra impressora; o Android abre a janelinha de impressão e o atendente toca em Imprimir */
export async function imprimirVia(v: Via): Promise<void> {
  const p = plugin()
  if (!p) throw new Error('Esta maquininha ainda não imprime: instale o app novo (conquistapark.com.br/app).')
  await p.imprimir({ html: htmlDaVia(v), titulo: `${v.titulo}${v.conta ? ` - conta ${v.conta}` : ''}` })
}

/** quais serviços de impressão o aparelho tem (diagnóstico) */
export async function servicosDeImpressao(): Promise<string> {
  const p = plugin()
  if (!p) return ''
  try { return (await p.servicos()).servicos ?? '' } catch { return '' }
}
