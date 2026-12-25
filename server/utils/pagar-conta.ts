/**
 * O PAGAMENTO DE UMA CONTA, num lugar só. Dois chamadores: a rota `conta/<id>/pagar` (o atendente diz
 * como recebeu) e o Pix com QR Code (`pix-maquininha.ts`, quando o Asaas diz que o dinheiro caiu).
 * A mesma `chave` nunca entra duas vezes.
 */
import { type ContextoDaComanda, reaisTexto, recusa, registrar, soltarPulseiras, SQL_PAGO, SQL_TOTAL } from './comandas'
import { tx } from './db'

const NOME_DA_FORMA: Record<string, string> = { dinheiro: 'Dinheiro', pix: 'Pix', debito: 'Débito', credito: 'Crédito' }

export async function registrarPagamentoDaConta(c: ContextoDaComanda, id: string, a: {
  pagamentos: { forma: string; valorCents: number; recebidoCents: number | null }[]
  /** 'se_zerar': fecha só se este pagamento cobrir tudo (o cliente pode ter consumido com o QR na tela) */
  fechar: boolean | 'se_zerar'
  nota: string
  chave: string | null
  /** id da cobrança no Asaas, quando foi pago pelo QR da maquininha */
  pixAsaas?: string
}): Promise<void> {
  const { pagamentos, nota, chave } = a
  await tx(async (cl) => {
    const conta = (await cl.query(`SELECT * FROM comandas WHERE org_id = $1 AND id = $2 FOR UPDATE`, [c.orgId, id])).rows[0]
    if (!conta) throw createError({ statusCode: 404, statusMessage: 'Conta não encontrada.' })
    if (chave) {
      const ja = (await cl.query(`SELECT 1 FROM comanda_historico WHERE comanda_id = $1 AND acao = 'pagamento' AND detalhes->>'chave' = $2 LIMIT 1`, [id, chave])).rows[0]
      if (ja) return // já registrado numa tentativa anterior: responde como se tivesse feito agora
    }
    if (!['aberta', 'nao_paga', 'cobrada'].includes(conta.situacao)) {
      recusa(conta.situacao === 'juntada' ? 'Esta conta foi juntada com outra. Feche a conta que recebeu os itens.' : 'Esta conta já está fechada.', 'ja_fechada')
    }
    const { t, pg } = (await cl.query(`SELECT ${SQL_TOTAL} AS t, ${SQL_PAGO} AS pg FROM comandas c WHERE c.id = $1`, [id])).rows[0]
    // falta negativa: item cancelado/movido depois de pagar. Não trava: fecha sem cobrar (a sobra fica no histórico).
    const falta = Math.max(Number(t) - Number(pg), 0)
    const agora = pagamentos.reduce((s, p) => s + p.valorCents, 0)
    const fechar = a.fechar === 'se_zerar' ? agora === falta : a.fechar
    if (agora > falta) recusa(`O pagamento (${reaisTexto(agora)}) passa do que falta (${reaisTexto(falta)}).`, 'passou', { faltaCents: falta })
    if (fechar && agora !== falta) {
      recusa(`Ainda faltam ${reaisTexto(falta - agora)} para fechar a conta.`, 'falta', { faltaCents: falta - agora })
    }

    for (const p of pagamentos) {
      await cl.query(
        `INSERT INTO comanda_pagamentos (org_id, comanda_id, forma, valor_cents, recebido_cents, feito_por, aparelho, link_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [c.orgId, id, p.forma, p.valorCents, p.recebidoCents, c.usuarioId, c.aparelho, c.linkId ?? null])
    }
    if (pagamentos.length) {
      await registrar(cl, c, {
        comandaId: id, acao: 'pagamento',
        descricao: (a.pixAsaas ? 'Pago pelo QR Code do Pix: ' : 'Pagamento: ') + pagamentos.map((p) => `${NOME_DA_FORMA[p.forma]} ${reaisTexto(p.valorCents)}`
          + (p.recebidoCents != null && p.recebidoCents > p.valorCents ? ` (recebeu ${reaisTexto(p.recebidoCents)}, troco ${reaisTexto(p.recebidoCents - p.valorCents)})` : '')).join(' + ')
          + (nota ? ` — ${nota}` : ''),
        detalhes: { pagamentos, ...(nota ? { nota } : {}), ...(chave ? { chave } : {}), ...(a.pixAsaas ? { pixAsaas: a.pixAsaas } : {}) },
      })
    }

    if (fechar) {
      const depois = conta.situacao === 'nao_paga' || conta.situacao === 'cobrada'
      await cl.query(
        `UPDATE comandas SET situacao = $2, fechada_em = now(), fechada_por = $3,
                encerrada_em = CASE WHEN $4 THEN now() ELSE encerrada_em END,
                encerrada_por = CASE WHEN $4 THEN $3 ELSE encerrada_por END
          WHERE id = $1`, [id, depois ? 'paga_depois' : 'paga', c.usuarioId, depois])
      await soltarPulseiras(cl, c, id, 'paga')
      await registrar(cl, c, {
        comandaId: id, acao: 'fechar',
        descricao: `Conta ${conta.numero} fechada — total ${reaisTexto(Number(t))}${depois ? ' (paga depois da cobrança)' : ''}. Pulseira liberada.`,
      })
    }
  })
}
