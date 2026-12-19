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
import { LOGO_VIA } from '~/composables/logo-via'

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

/**
 * Mostrar o botão Imprimir? Sempre que a tela roda dentro do app da maquininha, mesmo num APK
 * antigo (19/12/2026: escondido, o dono não achava o botão). Sem o plugin, o toque avisa pra
 * instalar o app novo em conquistapark.com.br/app.
 */
export function mostrarImprimir(): boolean {
  if (typeof window === 'undefined') return false
  try { return !!(globalThis as any).Capacitor?.isNativePlatform?.() } catch { return false }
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

/**
 * HTML da via pra bobina de 58 mm (área útil ~48 mm), só preto: logo no topo, título entre
 * linhas duplas, dados da conta, itens (qtd × nome, valor; "R$ x cada" quando qtd > 1),
 * descontos, TOTAL grande e centralizado, rodapé. Sem fundo preto (o Android pode omitir fundos).
 */
export function htmlDaVia(v: Via): string {
  const qtdItens = v.linhas.reduce((s, l) => s + (Number(l.qtd) || 0), 0)
  const linhas = v.linhas.map((l) => {
    const cada = l.qtd > 1 && l.valorCents ? `<div class="cada">${reais(Math.round(l.valorCents / l.qtd))} cada</div>` : ''
    return `<tr><td class="q">${l.qtd}x</td><td class="n">${esc(l.nome)}${cada}</td><td class="v">${reais(l.valorCents)}</td></tr>`
  }).join('')
  const extras = (v.extras ?? []).map((e) => `<tr><td>${esc(e.rotulo)}</td><td class="v">${e.valorCents < 0 ? `- ${reais(-e.valorCents)}` : reais(e.valorCents)}</td></tr>`).join("")
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@page{size:58mm auto;margin:0}
*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}
html,body{margin:0;padding:0;background:#fff}
body{width:58mm;padding:2mm 5mm 6mm;font-family:Arial,Helvetica,sans-serif;font-size:10pt;line-height:1.25;color:#000}
.logo{display:block;width:40mm;margin:0 auto 1mm;image-rendering:pixelated}
.site{text-align:center;font-size:8pt;margin:0 0 2.5mm}
.titulo{border-top:2px solid #000;border-bottom:2px solid #000;padding:1.2mm 0;margin:0 0 2.5mm;text-align:center;font-size:11pt;font-weight:bold;text-transform:uppercase;letter-spacing:.3mm}
.dados{width:100%;border-collapse:collapse;margin:0 0 1mm}.dados td{padding:.4mm 0;vertical-align:top}.dados .r{width:15mm;font-weight:bold}
.sep{border:0;border-top:1px dashed #000;margin:2mm 0}
.itens{width:100%;border-collapse:collapse}.itens th{font-size:8pt;font-weight:bold;text-align:left;padding:0 0 1mm;border-bottom:1px solid #000}
.itens td{padding:1.1mm 0;vertical-align:top;border-bottom:1px dotted #000}.itens tr:last-child td{border-bottom:0}
.q{width:7mm;font-weight:bold;white-space:nowrap}.n{padding-right:1.5mm;word-break:break-word}
.v{text-align:right;white-space:nowrap}.itens th.v{text-align:right}
.cada{font-size:8pt}
.extras{width:100%;border-collapse:collapse}.extras td{padding:.6mm 0}
.total{border-top:2px solid #000;border-bottom:2px solid #000;margin:2.5mm 0;padding:1.5mm 0;text-align:center}
.total .r{font-size:9pt;font-weight:bold;text-transform:uppercase;letter-spacing:.3mm}
.total .valor{font-size:18pt;font-weight:bold;margin-top:.5mm}
.rod{text-align:center;font-size:9pt;margin:0}.rod b{font-size:10pt}.miudo{font-size:7.5pt;margin-top:1.5mm}
</style></head><body>
<img class="logo" src="${LOGO_VIA}" alt="Conquista Park">
<p class="site">conquistapark.com.br</p>
<div class="titulo">${esc(v.titulo)}</div>
<table class="dados">
${v.conta ? `<tr><td class="r">Conta</td><td>nº ${esc(v.conta)}</td></tr>` : ''}
${v.cliente ? `<tr><td class="r">Cliente</td><td>${esc(v.cliente)}</td></tr>` : ''}
<tr><td class="r">Data</td><td>${agora(v.quando)}</td></tr>
</table>
<hr class="sep">
<table class="itens"><tr><th>Qtd</th><th>Produto</th><th class="v">Valor</th></tr>
${linhas || '<tr><td colspan="3">Nenhum item</td></tr>'}</table>
<hr class="sep">
<table class="extras"><tr><td>Itens</td><td class="v">${qtdItens}</td></tr>${extras}</table>
<div class="total"><div class="r">${esc(v.totalRotulo ?? 'Total')}</div><div class="valor">${reais(v.totalCents)}</div></div>
<p class="rod"><b>${esc(v.rodape ?? 'Obrigado pela visita!')}</b></p>
<p class="rod">Volte sempre ao Conquista Park</p>
<p class="rod miudo">Via do cliente - não é documento fiscal</p>
</body></html>`
}

/** manda pra impressora; o Android abre a janelinha de impressão e o atendente toca em Imprimir */
export async function imprimirVia(v: Via): Promise<void> {
  // os erros levam `statusMessage`: o mensagemDoErro das telas mostra o motivo real, não o genérico
  const falha = (msg: string) => Object.assign(new Error(msg), { statusMessage: msg })
  let p: any = null
  try { p = plugin() } catch (e: any) { throw falha(`Impressora indisponível: ${e?.message ?? e}`) }
  if (!p) throw falha('Esta maquininha ainda não imprime: instale o app novo em conquistapark.com.br/app e tente de novo.')
  try {
    await p.imprimir({ html: htmlDaVia(v), titulo: `${v.titulo}${v.conta ? ` - conta ${v.conta}` : ''}` })
  } catch (e: any) {
    const msg = String(e?.message ?? e ?? '')
    if (/not implemented|não implementado|UNIMPLEMENTED/i.test(msg)) throw falha('Esta maquininha ainda não imprime: instale o app novo em conquistapark.com.br/app e tente de novo.')
    throw falha(`A impressora não imprimiu: ${msg || 'sem resposta'}`)
  }
}

/** quais serviços de impressão o aparelho tem (diagnóstico) */
export async function servicosDeImpressao(): Promise<string> {
  const p = plugin()
  if (!p) return ''
  try { return (await p.servicos()).servicos ?? '' } catch { return '' }
}
