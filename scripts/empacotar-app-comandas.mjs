/**
 * Empacota as telas do app das maquininhas (`app-tablet/dist`, depois do `vite build`) para a
 * atualização sozinha, sem reinstalar o APK.
 *
 * Gera, dentro de `public/comandas-app/` (o site serve esses arquivos):
 *  - `telas-<versao>.zip` → as telas que a maquininha baixa;
 *  - `versao.json`        → { versao, arquivo, checksum, apkMinimo, apk } que ela consulta.
 * E grava `app-tablet/dist/versao-telas.json`, para o app saber qual versão das telas ele roda.
 *
 * A versão é o hash do conteúdo das telas: mesmo código → mesma versão (não baixa à toa).
 * `apkMinimo` vem de `app-tablet/package.json` (campo `apkMinimo`): telas que dependem de uma
 * parte nativa nova só vão para maquininhas com o APK daquela versão em diante.
 *
 * Roda no build da imagem (Dockerfile) a cada publicação do site, e à mão:
 *   cd app-tablet && npx vite build && node ../scripts/empacotar-app-comandas.mjs
 * Sem dependências: o zip é montado aqui mesmo (zlib do Node).
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'

const raiz = fileURLToPath(new URL('..', import.meta.url))
const dist = join(raiz, 'app-tablet', 'dist')
const saida = join(raiz, 'public', 'comandas-app')
const ARQUIVO_VERSAO = 'versao-telas.json'

function listar(pasta) {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome)
    return statSync(caminho).isDirectory() ? listar(caminho) : [caminho]
  })
}

const arquivos = listar(dist)
  .map(caminho => ({ nome: relative(dist, caminho).split(sep).join('/'), caminho }))
  .filter(a => a.nome !== ARQUIVO_VERSAO)
  .sort((a, b) => (a.nome < b.nome ? -1 : 1))
if (!arquivos.some(a => a.nome === 'index.html')) throw new Error('app-tablet/dist sem index.html: rode o vite build antes')

const hash = createHash('sha256')
for (const a of arquivos) hash.update(a.nome).update('\0').update(readFileSync(a.caminho)).update('\0')
const versao = hash.digest('hex').slice(0, 12)

const conteudoVersao = Buffer.from(JSON.stringify({ versao }))
writeFileSync(join(dist, ARQUIVO_VERSAO), conteudoVersao)
const entradas = [...arquivos.map(a => ({ nome: a.nome, dados: readFileSync(a.caminho) })), { nome: ARQUIVO_VERSAO, dados: conteudoVersao }]

/** zip simples (deflate), com data fixa: o mesmo conteúdo dá sempre o mesmo arquivo */
function montarZip(lista) {
  const partes = []
  const central = []
  let deslocamento = 0
  const DATA = 0x5A21 // 01/01/2025
  for (const e of lista) {
    const nome = Buffer.from(e.nome, 'utf8')
    const comprimido = deflateRawSync(e.dados, { level: 9 })
    const crc = crc32(e.dados)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034B50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(DATA, 12)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comprimido.length, 18); local.writeUInt32LE(e.dados.length, 22)
    local.writeUInt16LE(nome.length, 26); local.writeUInt16LE(0, 28)
    partes.push(local, nome, comprimido)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014B50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8)
    c.writeUInt16LE(8, 10); c.writeUInt16LE(0, 12); c.writeUInt16LE(DATA, 14)
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comprimido.length, 20); c.writeUInt32LE(e.dados.length, 24)
    c.writeUInt16LE(nome.length, 28); c.writeUInt32LE(deslocamento, 42)
    central.push(c, nome)
    deslocamento += 30 + nome.length + comprimido.length
  }
  const tamanhoCentral = central.reduce((s, b) => s + b.length, 0)
  const fim = Buffer.alloc(22)
  fim.writeUInt32LE(0x06054B50, 0); fim.writeUInt16LE(lista.length, 8); fim.writeUInt16LE(lista.length, 10)
  fim.writeUInt32LE(tamanhoCentral, 12); fim.writeUInt32LE(deslocamento, 16)
  return Buffer.concat([...partes, ...central, fim])
}

const zip = montarZip(entradas)
const pacoteTablet = JSON.parse(readFileSync(join(raiz, 'app-tablet', 'package.json'), 'utf8'))
const apkMinimo = String(pacoteTablet.apkMinimo ?? '0')
/** APK mais novo publicado (release `comandas-app-<versao>` no GitHub): a maquininha com APK mais
 *  velho mostra "Atualizar o app" e baixa pelo Wi-Fi (APK 1.21+) */
const apkAtual = String(pacoteTablet.apkAtual ?? '')
const apk = apkAtual
  ? { versao: apkAtual, url: `https://github.com/guilhermevv123/fazendapark/releases/download/comandas-app-${apkAtual}/Comandas-Conquista-Park-${apkAtual}.apk` }
  : undefined
const arquivo = `telas-${versao}.zip`

rmSync(saida, { recursive: true, force: true })
mkdirSync(saida, { recursive: true })
writeFileSync(join(saida, arquivo), zip)
writeFileSync(join(saida, 'versao.json'), JSON.stringify({
  versao,
  arquivo,
  checksum: createHash('sha256').update(zip).digest('hex'),
  apkMinimo,
  apk,
}, null, 2))
console.log(`app das comandas: telas ${versao} (${(zip.length / 1024).toFixed(0)} KB, ${entradas.length} arquivos, APK mínimo ${apkMinimo})`)
