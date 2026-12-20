/**
 * POST /api/comandas/gestao/maquininhas — pareia, muda e desliga maquininha (gerente, 062).
 *
 * `{ acao: 'parear', codigo, nome, nivel }` → a maquininha que está mostrando esse código passa
 *   a ser desta organização, com esse nome e essa função. Ela percebe sozinha em segundos.
 * `{ acao: 'mudar', id, nome?, nivel?, vendeIngresso? }` → troca o nome, a função ou se ela vende
 *   ingresso presencial (065). Vale na próxima chamada dela.
 * `{ acao: 'desligar', id }` → para de funcionar na hora; o app volta a mostrar um código novo.
 */
import { NIVEIS, NOME_DO_NIVEL, esquecerMaquininhas, exigirNivel, recusa, registrar, texto, type Nivel } from '../../../utils/comandas'
import { q1 } from '../../../utils/db'

function nivelValido(v: unknown): Nivel {
  if (!NIVEIS.includes(v as Nivel)) recusa('Escolha a função da maquininha.', 'nivel')
  return v as Nivel
}

export default defineEventHandler(async (event) => {
  const c = exigirNivel(event, 'gerente')
  // maquininha não pareia maquininha: isto é do painel, com login de gente
  if (c.maquininhaId) throw createError({ statusCode: 403, statusMessage: 'Use o painel.' })
  const b = (await readBody<Record<string, any>>(event)) ?? {}

  if (b.acao === 'parear') {
    const codigo = String(b.codigo ?? '').replace(/\D/g, '')
    if (codigo.length !== 6) recusa('Digite os 6 números que aparecem na tela da maquininha.', 'codigo')
    const nome = texto(b.nome, 60)
    if (!nome || nome.length < 2) recusa('Dê um nome à maquininha (ex.: Bar da piscina 1).', 'nome')
    const nivel = nivelValido(b.nivel)
    const m = await q1<any>(
      `UPDATE comanda_maquininhas
          SET org_id = $2, nome = $3, nivel = $4, liberada_por = $5, liberada_em = now()
        WHERE codigo = $1 AND org_id IS NULL AND desativada_em IS NULL
        RETURNING id, aparelho`, [codigo, c.orgId, nome, nivel, c.usuarioId])
    if (!m) recusa('Nenhuma maquininha mostrando esse código. Confira os números na tela dela.', 'codigo')
    await registrar(null, c, { acao: 'maquininha', descricao: `Liberou a maquininha ${nome} como ${NOME_DO_NIVEL[nivel]}`, detalhes: { maquininha: m.id, aparelho: m.aparelho } })
    return { id: m.id }
  }

  const m = await q1<any>(`SELECT id, nome, nivel, vende_ingresso FROM comanda_maquininhas WHERE org_id = $1 AND id::text = $2`, [c.orgId, String(b.id ?? '')])
  if (!m) recusa('Maquininha não encontrada.', 'maquininha')

  if (b.acao === 'mudar') {
    const nome = b.nome === undefined ? m.nome : texto(b.nome, 60)
    if (!nome || nome.length < 2) recusa('Dê um nome à maquininha.', 'nome')
    const nivel = b.nivel === undefined ? m.nivel : nivelValido(b.nivel)
    const vende = typeof b.vendeIngresso === 'boolean' ? b.vendeIngresso : !!m.vende_ingresso
    await q1(`UPDATE comanda_maquininhas SET nome = $2, nivel = $3, vende_ingresso = $4 WHERE id = $1 RETURNING id`, [m.id, nome, nivel, vende])
    esquecerMaquininhas() // a função nova vale já na próxima chamada dela
    const mudou = [nome !== m.nome ? `nome para ${nome}` : '', nivel !== m.nivel ? `função para ${NOME_DO_NIVEL[nivel as Nivel]}` : '',
      vende !== !!m.vende_ingresso ? (vende ? 'passa a vender ingresso' : 'não vende mais ingresso') : ''].filter(Boolean).join(' e ')
    if (mudou) await registrar(null, c, { acao: 'maquininha', descricao: `Mudou a maquininha ${m.nome}: ${mudou}`, detalhes: { maquininha: m.id } })
    return { ok: true }
  }
  if (b.acao === 'desligar') {
    await q1(`UPDATE comanda_maquininhas SET desativada_em = now(), desativada_por = $2 WHERE id = $1 AND desativada_em IS NULL RETURNING id`, [m.id, c.usuarioId])
    esquecerMaquininhas() // desligada para na hora
    await registrar(null, c, { acao: 'maquininha', descricao: `Desligou a maquininha ${m.nome}`, detalhes: { maquininha: m.id } })
    return { ok: true }
  }
  recusa('Ação desconhecida.', 'acao')
})
