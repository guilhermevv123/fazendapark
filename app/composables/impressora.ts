/**
 * Via de consumo impressa na maquininha (19/12/2026, pedido do dono).
 *
 * Sem o SDK da Gertec: o APK 1.19 traz o plugin nativo `Impressora`, que manda o HTML da via pro
 * serviço de impressão do próprio Android (bobina de 58 mm). Aqui só se monta o HTML e se chama o
 * plugin pelo `window.Capacitor` (o site não depende do pacote do Capacitor).
 *
 * Fora do APK, ou num APK antigo (sem o plugin), o botão Imprimir não aparece.
 */
import { ref } from 'vue'
import { reais } from '~/composables/formato'
import { LOGO_VIA } from '~/composables/logo-via'
import QRCode from 'qrcode'

/**
 * 20/12/2026 (dono: "quando eu clicar pra imprimir deve aparecer algo carregando e, quando terminar,
 * volta ao normal"). Fica ligado do clique até o papel parar de sair: o envio pela conexão termina
 * antes do papel, então soma o tempo que a bobina leva pra puxar a via (estimado pela altura).
 * O app da maquininha (App.vue) mostra "Imprimindo…" na tela inteira enquanto isto estiver ligado.
 */
export const impressoraOcupada = ref(false)
/** a TSG810 puxa uns 50 mm de papel por segundo; 8 pontos por mm */
function tempoDoPapelMs(alturaPx: number): number {
  return Math.min(15000, Math.max(1500, Math.round((alturaPx / 8 / 50) * 1000) + 800))
}
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))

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
  /** QR de cada ingresso vendido na maquininha (20/12/2026), com o código embaixo */
  qrs?: { texto: string; legenda: string }[]
  /**
   * Papel CURTO (25/12/2026, dono: "economize papel"): o ingresso sem logo, sem tabela e sem
   * total — só o nome do parque, o título, as linhas de texto, o QR grande e o código.
   */
  compacto?: boolean
  /** papel curto: texto à esquerda e, na mesma linha, em destaque à direita (o código de devolução) */
  colunas?: { esq: string; dir: string }[]
  /** ainda menor (25/12/2026, dono: "faz esse papel menor"): logo pequena e letras apertadas */
  mini?: boolean
}

/** os módulos do QR (sem margem): size × size, true = preto */
function modulosDoQr(texto: string): { size: number; preto: (l: number, c: number) => boolean } {
  const m = (QRCode as any).create(texto, { errorCorrectionLevel: 'M' }).modules
  return { size: m.size, preto: (l: number, c: number) => !!m.get(l, c) }
}
/** o QR em SVG (pro caminho antigo, o HTML da via) */
export function svgDoQr(texto: string): string {
  const q = modulosDoQr(texto)
  let d = ''
  for (let l = 0; l < q.size; l++) for (let c = 0; c < q.size; c++) if (q.preto(l, c)) d += `M${c + 4} ${l + 4}h1v1h-1z`
  const n = q.size + 8
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges" style="display:block;width:40mm;height:40mm;margin:0 auto"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`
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
${(v.qrs ?? []).map((x) => `${svgDoQr(x.texto)}<p class="rod"><b>${esc(x.legenda)}</b></p><hr class="sep">`).join('')}
<p class="rod"><b>${esc(v.rodape ?? 'Obrigado pela visita!')}</b></p>
<p class="rod">Volte sempre ao Conquista Park</p>
<p class="rod miudo">Via do cliente - não é documento fiscal</p>
</body></html>`
}

/* ---------- impressão direta (APK 1.20): a via vira imagem e vai em ESC/POS pela InnerPrinter ---------- */

/** largura da cabeça térmica da bobina de 58 mm (203 dpi): 384 pontos = 48 bytes por linha */
const LARGURA = 384
const MARGEM = 6 // 0,75 mm: o texto vai quase até a borda da área que a cabeça imprime (48 mm)

function carregarImagem(src: string): Promise<HTMLImageElement | null> {
  return new Promise((ok) => {
    const img = new Image()
    img.onload = () => ok(img)
    img.onerror = () => ok(null)
    img.src = src
  })
}

/** quebra o texto em linhas que cabem em `largura` (palavra grande demais é cortada por letra) */
function quebrar(ctx: CanvasRenderingContext2D, texto: string, largura: number): string[] {
  const linhas: string[] = []
  let atual = ''
  for (const palavra of String(texto ?? '').split(/\s+/).filter(Boolean)) {
    const tentativa = atual ? `${atual} ${palavra}` : palavra
    if (ctx.measureText(tentativa).width <= largura) { atual = tentativa; continue }
    if (atual) linhas.push(atual)
    atual = palavra
    while (ctx.measureText(atual).width > largura && atual.length > 1) {
      let n = atual.length - 1
      while (n > 1 && ctx.measureText(atual.slice(0, n)).width > largura) n--
      linhas.push(atual.slice(0, n))
      atual = atual.slice(n)
    }
  }
  if (atual) linhas.push(atual)
  return linhas.length ? linhas : ['']
}

/**
 * Desenha a via (mesmo conteúdo do htmlDaVia) num canvas de 384 px de largura, só preto e
 * branco: logo, título entre linhas duplas, dados, itens, total grande e rodapé.
 */
export async function desenharVia(v: Via): Promise<HTMLCanvasElement> {
  const rascunho = document.createElement('canvas')
  rascunho.width = LARGURA
  /*
   * A via cresce com o pedido (20/12/2026, dono: "tem que ser grande conforme o pedido"): a largura
   * é sempre a do papel; o comprimento sai do que foi desenhado (o `final` lá embaixo corta no fim).
   * O rascunho só precisa ser folgado: conta as quebras de linha reais de cada nome (medidas numa
   * largura menor que a de verdade, pra sobrar), em vez de um palpite fixo que cortava o TOTAL de
   * pedido com muitos nomes compridos.
   */
  const medir = document.createElement('canvas').getContext('2d')!
  medir.font = '800 26px Roboto, Arial, Helvetica, sans-serif'
  const linhasDe = (t: unknown) => quebrar(medir, String(t ?? ''), 150).length
  rascunho.height = Math.min(32000, 1100
    + v.linhas.reduce((s, l) => s + linhasDe(l.nome) * 28 + 70, 0)
    + (v.extras?.length ?? 0) * 40
    + (v.qrs?.length ?? 0) * 460
    + (v.colunas ?? []).reduce((s, k) => s + linhasDe(k.esq) * 28 + 10, 0)
    + (linhasDe(v.cliente) + linhasDe(v.titulo) + linhasDe(v.rodape)) * 34)
  const ctx = rascunho.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, rascunho.width, rascunho.height)
  ctx.fillStyle = '#000'
  ctx.strokeStyle = '#000'
  ctx.textBaseline = 'top'
  const fam = 'Roboto, Arial, Helvetica, sans-serif'
  const fonte = (px: number, peso = 600) => { ctx.font = `${peso} ${px}px ${fam}` }
  const util = LARGURA - MARGEM * 2
  const dir = LARGURA - MARGEM
  let y = 6

  const centro = (t: string, px: number, peso = 600) => {
    fonte(px, peso)
    for (const l of quebrar(ctx, t, util)) {
      ctx.textAlign = 'center'
      ctx.fillText(l, LARGURA / 2, y)
      y += Math.round(px * 1.25)
    }
    ctx.textAlign = 'left'
  }
  const linhaCheia = (esp: number) => { ctx.fillRect(MARGEM, y, util, esp); y += esp }
  const tracejada = () => {
    for (let x = MARGEM; x < dir; x += 12) ctx.fillRect(x, y, 7, 2)
    y += 2
  }
  const pontilhada = () => {
    for (let x = MARGEM; x < dir; x += 6) ctx.fillRect(x, y, 2, 2)
    y += 2
  }
  const esqDir = (esq: string, direita: string, px: number, pesoEsq = 600, pesoDir = 700) => {
    fonte(px, pesoDir)
    const lDir = ctx.measureText(direita).width
    ctx.textAlign = 'right'
    ctx.fillText(direita, dir, y)
    ctx.textAlign = 'left'
    fonte(px, pesoEsq)
    const linhas = quebrar(ctx, esq, util - lDir - 12)
    for (const l of linhas) { ctx.fillText(l, MARGEM, y); y += Math.round(px * 1.25) }
  }

  const cortar = () => {
    const final = document.createElement('canvas')
    final.width = LARGURA
    final.height = Math.ceil(y / 8) * 8
    const fctx = final.getContext('2d')!
    fctx.fillStyle = '#fff'
    fctx.fillRect(0, 0, final.width, final.height)
    fctx.drawImage(rascunho, 0, 0)
    return final
  }

  if (v.compacto) {
    // a logo volta no papel curto (dono, 25/12/2026: 'cadê a logotipo'); no tamanho original, nítida
    const logoC = await carregarImagem(LOGO_VIA)
    if (logoC) {
      const w = Math.min(v.mini ? 190 : logoC.width, LARGURA - MARGEM * 2)
      const h = Math.round(logoC.height * (w / logoC.width))
      ctx.drawImage(logoC, (LARGURA - w) / 2, y, w, h)
      y += h + 6
    } else centro('CONQUISTA PARK', 22, 800)
    centro(String(v.titulo).toUpperCase(), 24, 800)
    centro(agora(v.quando), 18, 500)
    for (const l of v.linhas) centro(l.nome, 22, 700)
    if (v.colunas?.length) {
      y += 6; tracejada(); y += 8
      for (const k of v.colunas) { esqDir(k.esq, k.dir, 22, 600, 800); y += 2 }
      y += 4; tracejada(); y += 6
    }
    if (v.cliente) centro(String(v.cliente), 20, 500)
    for (const x of v.qrs ?? []) {
      const q = modulosDoQr(x.texto)
      const px = Math.max(3, Math.min(8, Math.floor((util - 32) / q.size)))
      const lado = q.size * px
      const x0 = Math.round((LARGURA - lado) / 2)
      y += 32 // margem branca de 4 módulos: a câmera lê do papel sem errar (auditoria 25/12)
      for (let l = 0; l < q.size; l++) for (let c = 0; c < q.size; c++) if (q.preto(l, c)) ctx.fillRect(x0 + c * px, y + l * px, px, px)
      y += lado + 32
      centro(x.legenda, 22, 800)
    }
    if (v.rodape) centro(v.rodape, 18, 500)
    y += 8
    return cortar()
  }

  // logo (já é 1 bit, 360 px de largura)
  const logo = await carregarImagem(LOGO_VIA)
  if (logo) {
    const w = Math.min(logo.width, LARGURA - MARGEM * 2) // tamanho original (360): sem reamostrar, a logo sai nítida
    const h = Math.round(logo.height * (w / logo.width))
    ctx.drawImage(logo, (LARGURA - w) / 2, y, w, h)
    y += h + 4
  }
  centro('conquistapark.com.br', 18, 500)
  y += 8

  // título entre linhas duplas
  linhaCheia(3); y += 3; linhaCheia(2); y += 8
  centro(String(v.titulo).toUpperCase(), 26, 800)
  y += 2
  linhaCheia(2); y += 3; linhaCheia(3); y += 12

  // dados
  const dado = (rotulo: string, valor: string) => {
    fonte(22, 800)
    ctx.fillText(rotulo, MARGEM, y)
    fonte(22, 500)
    const linhas = quebrar(ctx, valor, util - 96)
    for (const l of linhas) { ctx.fillText(l, MARGEM + 96, y); y += 28 }
  }
  if (v.conta) dado('Conta', `nº ${v.conta}`)
  if (v.cliente) dado('Cliente', String(v.cliente))
  dado('Data', agora(v.quando))
  y += 8; tracejada(); y += 12

  // itens
  fonte(18, 800)
  ctx.fillText('QTD', MARGEM, y)
  ctx.fillText('PRODUTO', MARGEM + 52, y)
  ctx.textAlign = 'right'; ctx.fillText('VALOR', dir, y); ctx.textAlign = 'left'
  y += 24; linhaCheia(2); y += 8
  if (!v.linhas.length) { fonte(22, 500); ctx.fillText('Nenhum item', MARGEM, y); y += 30 }
  v.linhas.forEach((l, i) => {
    fonte(22, 800)
    ctx.fillText(`${l.qtd}x`, MARGEM, y)
    const valor = reais(l.valorCents)
    ctx.textAlign = 'right'; ctx.fillText(valor, dir, y); ctx.textAlign = 'left'
    const lValor = ctx.measureText(valor).width
    fonte(22, 600)
    const nomes = quebrar(ctx, l.nome, util - 52 - lValor - 10)
    for (const n of nomes) { ctx.fillText(n, MARGEM + 52, y); y += 28 }
    if (l.qtd > 1 && l.valorCents) {
      fonte(18, 500)
      ctx.fillText(`${reais(Math.round(l.valorCents / l.qtd))} cada`, MARGEM + 52, y)
      y += 24
    }
    y += 4
    if (i < v.linhas.length - 1) { pontilhada(); y += 8 }
  })
  y += 6; tracejada(); y += 12

  // resumo
  const qtdItens = v.linhas.reduce((s, l) => s + (Number(l.qtd) || 0), 0)
  esqDir('Itens', String(qtdItens), 22, 600, 700)
  for (const e of v.extras ?? []) esqDir(e.rotulo, e.valorCents < 0 ? `- ${reais(-e.valorCents)}` : reais(e.valorCents), 22, 600, 700)
  y += 10

  // total
  linhaCheia(3); y += 3; linhaCheia(2); y += 10
  centro(String(v.totalRotulo ?? 'Total').toUpperCase(), 20, 800)
  y += 2
  centro(reais(v.totalCents), 52, 800)
  y += 4
  linhaCheia(2); y += 3; linhaCheia(3); y += 16

  // um QR por ingresso, grande e com margem branca (a câmera da catraca lê do papel)
  for (const x of v.qrs ?? []) {
    const q = modulosDoQr(x.texto)
    const px = Math.max(3, Math.min(8, Math.floor((util - 32) / q.size)))
    const lado = q.size * px
    const x0 = Math.round((LARGURA - lado) / 2)
    y += 16
    for (let l = 0; l < q.size; l++) for (let c = 0; c < q.size; c++) if (q.preto(l, c)) ctx.fillRect(x0 + c * px, y + l * px, px, px)
    y += lado + 14
    centro(x.legenda, 24, 800)
    y += 6; tracejada(); y += 10
  }

  // rodapé
  centro(v.rodape ?? 'Obrigado pela visita!', 24, 800)
  centro('Volte sempre ao Conquista Park', 20, 500)
  y += 6
  centro('Via do cliente - não é documento fiscal', 16, 500)
  y += 10

  const final = document.createElement('canvas')
  final.width = LARGURA
  final.height = Math.ceil(y / 8) * 8
  const fctx = final.getContext('2d')!
  fctx.fillStyle = '#fff'
  fctx.fillRect(0, 0, final.width, final.height)
  fctx.drawImage(rascunho, 0, 0)
  return final
}

/**
 * Como a imagem vai pra impressora (20/12/2026: na TSG810 o GS v 0 saiu só numa faixa estreita
 * à esquerda e fraco). `Testar formatos` no Menu imprime os três; o que sair certo vira o padrão.
 *  - 'gsv0': GS v 0 com a largura em bytes (padrão ESC/POS)
 *  - 'gsv0-pontos': GS v 0 com a largura em pontos (alguns emuladores leem assim)
 *  - 'esc-estrela': ESC * 33, colunas de 24 pontos (o formato mais antigo e mais aceito)
 */
export type FormatoImagem = 'gsv0' | 'gsv0-pontos' | 'esc-estrela'
export const FORMATO_PADRAO: FormatoImagem = 'gsv0'

function formatoEscolhido(): FormatoImagem {
  try {
    const f = localStorage.getItem('impressora:formato')
    if (f === 'gsv0' || f === 'gsv0-pontos' || f === 'esc-estrela') return f
  } catch { /* sem armazenamento */ }
  return FORMATO_PADRAO
}

function pixelsEscuros(canvas: HTMLCanvasElement) {
  const { width: w, height: h } = canvas
  const px = canvas.getContext('2d')!.getImageData(0, 0, w, h).data
  return (x: number, y: number) => {
    if (x >= w || y >= h) return false
    const i = (y * w + x) * 4
    return px[i + 3]! > 0 && 0.299 * px[i]! + 0.587 * px[i + 1]! + 0.114 * px[i + 2]! < 170
  }
}

/** só os bytes da imagem (sem iniciar nem avançar o papel) */
function bytesDaImagem(canvas: HTMLCanvasElement, formato: FormatoImagem): number[] {
  const { width: w, height: h } = canvas
  const escuro = pixelsEscuros(canvas)
  const partes: number[] = []
  if (formato === 'esc-estrela') {
    partes.push(0x1b, 0x33, 24) // linha de 24 pontos: as faixas encostam uma na outra
    for (let y0 = 0; y0 < h; y0 += 24) {
      partes.push(0x1b, 0x2a, 33, w & 0xff, w >> 8)
      for (let x = 0; x < w; x++) {
        for (let k = 0; k < 3; k++) {
          let byte = 0
          for (let bit = 0; bit < 8; bit++) if (escuro(x, y0 + k * 8 + bit)) byte |= 0x80 >> bit
          partes.push(byte)
        }
      }
      partes.push(0x0a)
    }
    partes.push(0x1b, 0x32)
    return partes
  }
  const bytesLinha = Math.ceil(w / 8)
  const largura = formato === 'gsv0-pontos' ? bytesLinha * 8 : bytesLinha
  const FAIXA = 96
  for (let y0 = 0; y0 < h; y0 += FAIXA) {
    const alt = Math.min(FAIXA, h - y0)
    partes.push(0x1d, 0x76, 0x30, 0x00, largura & 0xff, largura >> 8, alt & 0xff, alt >> 8)
    for (let y = y0; y < y0 + alt; y++) {
      for (let b = 0; b < bytesLinha; b++) {
        let byte = 0
        for (let bit = 0; bit < 8; bit++) if (escuro(b * 8 + bit, y)) byte |= 0x80 >> bit
        partes.push(byte)
      }
    }
  }
  return partes
}

/** canvas → ESC/POS: inicia, imagem no formato escolhido e avança o papel pra destacar */
export function escposDaImagem(canvas: HTMLCanvasElement, formato: FormatoImagem = formatoEscolhido()): Uint8Array {
  const partes: number[] = [0x1b, 0x40, 0x1b, 0x61, 0x00, ...bytesDaImagem(canvas, formato)]
  partes.push(0x1b, 0x64, 0x05) // avança 5 linhas: a via sai inteira da serrilha
  return Uint8Array.from(partes)
}

/** amostra pro teste de formatos: moldura de borda a borda, letra grande e FIM na direita */
function amostraDeFormato(letra: string): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = LARGURA
  c.height = 96
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#000'
  g.fillRect(0, 0, c.width, 6); g.fillRect(0, c.height - 6, c.width, 6)
  g.fillRect(0, 0, 6, c.height); g.fillRect(c.width - 6, 0, 6, c.height)
  g.textBaseline = 'middle'
  g.font = '900 56px Roboto, Arial, Helvetica, sans-serif'
  g.textAlign = 'left'; g.fillText(letra, 16, 50)
  g.font = '800 26px Roboto, Arial, Helvetica, sans-serif'
  g.textAlign = 'center'; g.fillText('borda a borda', c.width / 2 + 10, 50)
  g.textAlign = 'right'; g.fillText('FIM', c.width - 16, 50)
  return c
}

/** imprime A, B e C (um de cada formato) e D só em texto, pra ver qual sai inteiro e escuro */
export async function imprimirTesteDeFormatos(): Promise<void> {
  const p = plugin()
  if (!p) throw Object.assign(new Error('Esta maquininha ainda não imprime.'), { statusMessage: 'Esta maquininha ainda não imprime.' })
  const texto = (t: string) => Array.from(new TextEncoder().encode(t))
  const partes: number[] = [0x1b, 0x40, 0x1b, 0x61, 0x00]
  const formatos: [string, FormatoImagem][] = [['A', 'gsv0'], ['B', 'gsv0-pontos'], ['C', 'esc-estrela']]
  for (const [letra, f] of formatos) {
    partes.push(...texto(`Formato ${letra}:\n`), ...bytesDaImagem(amostraDeFormato(letra), f), ...texto('\n'))
  }
  partes.push(...texto('Formato D (so texto):\n12345678901234567890123456789012\nCONQUISTA PARK - TOTAL R$ 13,34\n'))
  partes.push(0x1b, 0x64, 0x05)
  impressoraOcupada.value = true
  try {
    await p.enviar({ dados: paraBase64(Uint8Array.from(partes)) })
    await esperar(tempoDoPapelMs(3 * 96 + 200))
  } finally { impressoraOcupada.value = false }
}

function paraBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

const naoImplementado = (msg: string) => /not implemented|não implementado|UNIMPLEMENTED/i.test(msg)

/**
 * Imprime a via. APK 1.20+: direto na impressora interna (sem janela). Se o APK for antigo, ou a
 * impressora Bluetooth não responder, cai na janelinha de impressão do Android (APK 1.19); o motivo
 * fica guardado em localStorage `impressora:erro` pra diagnóstico.
 */
export async function imprimirVia(v: Via): Promise<void> {
  if (impressoraOcupada.value) return // já tem uma via saindo: dois toques no botão não imprimem duas
  impressoraOcupada.value = true
  try { await filaDaEntrada; await imprimirViaAgora(v) } finally { impressoraOcupada.value = false }
}

/**
 * Papel da leitura do QR (25/12/2026): sai por trás, SEM o "Imprimindo…" tomando a tela, senão a
 * próxima pessoa da fila esperava o papel da anterior. Um de cada vez, na ordem das leituras.
 */
let filaDaEntrada: Promise<void> = Promise.resolve()
export function imprimirPorTras(v: Via): Promise<void> {
  const vez = filaDaEntrada.then(async () => {
    while (impressoraOcupada.value) await esperar(200)
    await imprimirViaAgora(v, true)
  })
  filaDaEntrada = vez.catch(() => {})
  return vez
}

async function imprimirViaAgora(v: Via, porTras = false): Promise<void> {
  // os erros levam `statusMessage`: o mensagemDoErro das telas mostra o motivo real, não o genérico
  const falha = (msg: string) => Object.assign(new Error(msg), { statusMessage: msg })
  let p: any = null
  try { p = plugin() } catch (e: any) { throw falha(`Impressora indisponível: ${e?.message ?? e}`) }
  if (!p) throw falha('Esta maquininha ainda não imprime: instale o app novo em conquistapark.com.br/app e tente de novo.')
  try {
    const canvas = await desenharVia(v)
    const dados = paraBase64(escposDaImagem(canvas))
    await p.enviar({ dados })
    try { localStorage.removeItem('impressora:erro') } catch { /* sem armazenamento */ }
    await esperar(tempoDoPapelMs(canvas.height))
    return
  } catch (e: any) {
    const msg = String(e?.message ?? e ?? '')
    if (!naoImplementado(msg)) {
      try { localStorage.setItem('impressora:erro', `${new Date().toISOString()} ${msg}`) } catch { /* sem armazenamento */ }
    }
  }
  if (porTras) throw falha('O papel não saiu. Confira a impressora.') // nunca abre janela por cima da câmera
  impressoraOcupada.value = false // a janela do Android toma a tela: o "Imprimindo…" sai da frente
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
