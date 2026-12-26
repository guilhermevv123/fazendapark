/**
 * POST /api/comandas/conta/<id>/corrigir — toda correção de uma conta, num lugar só.
 *
 * `{ acao, motivo, pin?, ...campos da ação }`. Nada é apagado: item errado vira cancelado
 * (e o certo entra apontando pra ele), pagamento errado vira anulado, e cada ato vai pra
 * linha do tempo com quem fez, quando e o motivo.
 *
 * Quem pode:
 * - o ATENDENTE desfaz o próprio item dentro do prazo (`minutos_para_desfazer`);
 * - o CAIXA troca/move/junta, troca pulseira, marca menor, edita o nome;
 * - o GERENTE (ou o PIN dele digitado no tablet) faz o resto: cancelar fora do prazo,
 *   desconto, reabrir, anular pagamento, mudar limite, perdoar;
 * - TIRAR a venda inteira (teste/erro) ou DEVOLVER TUDO (cortesia, não cobrar): gerente, e só no painel (nunca na maquininha).
 */
import type { PoolClient } from 'pg'
import {
  configDaComanda, contaFinal, ctx, exigirGerente, nivelCobre, pixSoPeloQr, reaisTexto, recusa, registrar,
  resumoDaComanda, soltarPulseiras, SQL_PAGO, SQL_TOTAL, SQL_TOTAL_ITENS, texto, uidLimpo, type ContextoDaComanda,
} from '../../../../utils/comandas'
import { tx } from '../../../../utils/db'

type Corpo = Record<string, any> & { acao?: string; motivo?: string; pin?: string }

export default defineEventHandler(async (event) => {
  const c = ctx(event)
  const id = String(getRouterParam(event, 'id') ?? '')
  const b = (await readBody<Corpo>(event)) ?? {}
  const acao = String(b.acao ?? '')
  const motivo = texto(b.motivo, 200)
  const config = await configDaComanda(c.orgId)

  const precisaMotivo = () => { if (!motivo || motivo.length < 3) recusa('Escreva o motivo da correção.', 'motivo') }
  const precisaCaixa = () => { if (!nivelCobre(c.nivel, 'caixa')) recusa('Isto é feito no caixa ou pelo gerente.', 'so_caixa') }

  let destinoId: string | null = null
  await tx(async (cl) => {
    const conta = (await cl.query(`SELECT * FROM comandas WHERE org_id = $1 AND id = $2 FOR UPDATE`, [c.orgId, id])).rows[0]
    if (!conta) throw createError({ statusCode: 404, statusMessage: 'Conta não encontrada.' })
    const aberta = conta.situacao === 'aberta'
    const item = async (linhaId: unknown) => {
      const r = (await cl.query(
        `SELECT i.*, l.atendente_id, l.feito_em, l.aparelho, l.link_id FROM comanda_lancamento_itens i JOIN comanda_lancamentos l ON l.id = i.lancamento_id
          WHERE i.id = $1 AND i.comanda_id = $2 FOR UPDATE OF i`, [String(linhaId ?? ''), id])).rows[0]
      if (!r) recusa('Item não encontrado nesta conta.', 'item')
      if (r.cancelado) recusa('Este item já foi cancelado.', 'item_cancelado')
      return r
    }
    /** atendente no prazo, no próprio item → sozinho; senão, gerente */
    const autorizarItem = async (linha: any) => {
      // maquininha: "dela" é o que saiu deste aparelho (todas gravam o gerente que liberou);
      // link: o que saiu deste link — mesma regra do `pedidos/[id]/desfazer` (auditoria 19/12)
      const dele = c.maquininhaId ? linha.aparelho === c.aparelho
        : c.linkId ? linha.link_id === c.linkId : linha.atendente_id === c.usuarioId && !linha.link_id
      const noPrazo = Date.now() - new Date(linha.feito_em).getTime() <= config.minutosParaDesfazer * 60_000
      if (nivelCobre(c.nivel, 'caixa') && aberta) return null
      if (dele && noPrazo && aberta) return null
      return exigirGerente(c, b.pin)
    }
    const cancelar = async (linha: any, porque: string) => {
      await cl.query(`UPDATE comanda_lancamento_itens SET cancelado = true, cancelado_em = now(), cancelado_por = $2, cancelado_motivo = $3
                       WHERE id = $1`, [linha.id, c.usuarioId, porque])
    }
    const nomeG = (g: any) => (g && g.id !== c.usuarioId ? ` — liberado por ${g.nome}` : '')

    switch (acao) {
      /* ---------------------------------------------------------------- itens */
      case 'cancelar_item': {
        precisaMotivo()
        const linha = await item(b.itemId)
        const g = await autorizarItem(linha)
        await cancelar(linha, motivo!)
        await registrar(cl, c, { comandaId: id, acao: 'cancelar_item',
          descricao: `Cancelou ${linha.quantidade}× ${linha.nome} (${reaisTexto(linha.preco_cents * linha.quantidade)}) — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'quantidade': {
        precisaMotivo()
        const linha = await item(b.itemId)
        const nova = Math.trunc(Number(b.quantidade))
        if (!Number.isInteger(nova) || nova < 1 || nova > 999) recusa('Quantidade inválida.', 'quantidade')
        if (nova === linha.quantidade) recusa('A quantidade é a mesma.', 'igual')
        const g = await autorizarItem(linha)
        await cancelar(linha, `corrigido: quantidade ${linha.quantidade} → ${nova}. ${motivo}`)
        // o desconto acompanha a quantidade (proporcional) e o peso vai junto (auditoria 19/12:
        // antes a linha nova nascia sem desconto e o cliente passava a pagar mais)
        const descQ = Math.min(Math.round(Number(linha.desconto_cents ?? 0) * nova / linha.quantidade), linha.preco_cents * nova)
        await cl.query(
          `INSERT INTO comanda_lancamento_itens (org_id, lancamento_id, comanda_id, item_id, nome, preco_cents, quantidade, substitui_id, desconto_cents, desconto_motivo, peso_gramas)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [c.orgId, linha.lancamento_id, id, linha.item_id, linha.nome, linha.preco_cents, nova, linha.id, descQ, descQ ? linha.desconto_motivo : null, linha.peso_gramas ?? null])
        await registrar(cl, c, { comandaId: id, acao: 'corrigir_quantidade',
          descricao: `${linha.nome}: quantidade ${linha.quantidade} → ${nova} — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'devolver': {
        /*
         * 19/12/2026 (pedido do dono): o cliente devolve o que sobrou fechado (comprou 10
         * cervejas, devolve 1). Só no caixa/gerente e com a conta aberta. A quantidade sai dos
         * pedidos mais recentes daquele produto, pelo preço que foi cobrado em cada um.
         * Cortesia (R$ 0) não entra. Nunca devolve mais do que foi lançado.
         * 25/12/2026 (dono): produto A QUILO também volta, a porção pesada inteira (`itemId` diz qual).
         */
        precisaCaixa()
        // repetição da MESMA devolução (resposta perdida e toque de novo, 24/12/2026): a conta está
        // travada (FOR UPDATE acima), então dois envios iguais nunca passam juntos; o segundo vê o
        // primeiro gravado aqui e não devolve de novo
        const chave = typeof b.chave === 'string' && /^[\w:-]{8,120}$/.test(b.chave) ? b.chave : null
        if (chave && (await cl.query(
          `SELECT 1 FROM comanda_historico WHERE comanda_id = $1 AND acao = 'devolver' AND detalhes->>'chave' = $2 LIMIT 1`,
          [id, chave])).rows[0]) break
        if (!aberta) recusa('Esta conta já foi fechada. Devolução depois de pago é acertada no caixa, por fora.', 'conta_fechada')
        const porcao = b.itemId ? await item(b.itemId) : null
        if (porcao && porcao.peso_gramas == null) recusa('Escolha o item na lista de novo.', 'item')
        const qtd = porcao ? porcao.quantidade : Math.trunc(Number(b.quantidade))
        if (!Number.isInteger(qtd) || qtd < 1 || qtd > 999) recusa('Escolha quantas unidades voltam.', 'quantidade')
        const preco = Math.trunc(Number(b.precoCents))
        const produtoId = b.produtoId ? String(b.produtoId) : null
        const nomeProduto = String(b.nome ?? '')
        const linhas = porcao ? [porcao] : (await cl.query(
          `SELECT i.* FROM comanda_lancamento_itens i JOIN comanda_lancamentos l ON l.id = i.lancamento_id
            WHERE i.comanda_id = $1 AND NOT i.cancelado AND i.peso_gramas IS NULL AND i.preco_cents > 0 AND i.preco_cents = $2
              AND (CASE WHEN $3::uuid IS NULL THEN i.item_id IS NULL AND i.nome = $4 ELSE i.item_id = $3::uuid END)
            ORDER BY l.feito_em DESC, i.id DESC FOR UPDATE OF i`,
          [id, preco, produtoId, nomeProduto])).rows
        const temNaConta = linhas.reduce((s: number, l: any) => s + l.quantidade, 0)
        if (!temNaConta) recusa('Este item não está na conta.', 'item')
        if (qtd > temNaConta) recusa(`Só tem ${temNaConta} lançado(s) nesta conta. Não dá para devolver ${qtd}.`, 'mais_que_lancado')
        let falta = qtd
        let devolvidoCents = 0
        for (const l of linhas) {
          if (!falta) break
          const sai = Math.min(falta, l.quantidade)
          const fica = l.quantidade - sai
          await cancelar(l, `devolução: ${sai} de ${l.quantidade} devolvido(s) fechado(s)`)
          if (fica > 0) {
            // desconto proporcional ao que fica (antes ficava inteiro: 10× com R$ 10 de desconto,
            // devolvia 9 e a cerveja que sobrava saía de graça)
            const desc = Math.min(Math.round(Number(l.desconto_cents ?? 0) * fica / l.quantidade), l.preco_cents * fica)
            await cl.query(
              `INSERT INTO comanda_lancamento_itens (org_id, lancamento_id, comanda_id, item_id, nome, preco_cents, quantidade, substitui_id, desconto_cents, desconto_motivo)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [c.orgId, l.lancamento_id, id, l.item_id, l.nome, l.preco_cents, fica, l.id, desc, l.desconto_motivo])
            devolvidoCents += l.preco_cents * l.quantidade - Number(l.desconto_cents ?? 0) - (l.preco_cents * fica - desc)
          } else {
            devolvidoCents += l.preco_cents * l.quantidade - Number(l.desconto_cents ?? 0)
          }
          falta -= sai
        }
        // a conta não pode ficar devendo dinheiro ao cliente (ele já pagou uma parte)
        const v = (await cl.query(`SELECT ${SQL_TOTAL} AS total, ${SQL_PAGO} AS pago FROM comandas c WHERE c.id = $1`, [id])).rows[0]
        if (Number(v.pago) > Number(v.total)) {
          recusa('Esta conta já tem pagamento maior que o novo total. Acerte a devolução no caixa, por fora.', 'pago_maior')
        }
        await registrar(cl, c, { comandaId: id, acao: 'devolver',
          descricao: `Devolução: ${qtd}× ${linhas[0].nome} (−${reaisTexto(devolvidoCents)})`,
          detalhes: { produtoId, nome: linhas[0].nome, quantidade: qtd, precoCents: porcao ? Number(porcao.preco_cents) : preco, devolvidoCents, chave, ...(porcao ? { itemId: porcao.id } : {}) } })
        break
      }
      case 'trocar_item': {
        precisaMotivo()
        const linha = await item(b.itemId)
        const novo = (await cl.query(`SELECT * FROM comanda_itens WHERE org_id = $1 AND id = $2`, [c.orgId, String(b.novoItemId ?? '')])).rows[0]
        if (!novo) recusa('Escolha o item certo do cardápio.', 'novo_item')
        // produto no peso não entra por troca (cobrava o quilo inteiro, sem peso) — auditoria 24/12/2026
        if (novo.por_peso) recusa('Produto vendido ao quilo não entra por troca. Desfaça o item e pese na Balança.', 'por_peso')
        const qtd = Number.isInteger(Number(b.quantidade)) && Number(b.quantidade) > 0 ? Number(b.quantidade) : linha.quantidade
        const g = await autorizarItem(linha)
        await cancelar(linha, `trocado por ${novo.nome}. ${motivo}`)
        // o desconto que o item tinha continua valendo (até o valor do item novo)
        const descT = Math.min(Number(linha.desconto_cents ?? 0), novo.preco_cents * qtd)
        await cl.query(
          `INSERT INTO comanda_lancamento_itens (org_id, lancamento_id, comanda_id, item_id, nome, preco_cents, quantidade, substitui_id, desconto_cents, desconto_motivo)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [c.orgId, linha.lancamento_id, id, novo.id, novo.nome, novo.preco_cents, qtd, linha.id, descT, descT ? linha.desconto_motivo : null])
        await registrar(cl, c, { comandaId: id, acao: 'trocar_item',
          descricao: `Trocou ${linha.quantidade}× ${linha.nome} por ${qtd}× ${novo.nome} — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'desconto_item': {
        precisaMotivo()
        const linha = await item(b.itemId)
        const g = await exigirGerente(c, b.pin)
        const d = Math.trunc(Number(b.descontoCents))
        const cheio = linha.preco_cents * linha.quantidade
        if (!Number.isInteger(d) || d < 0 || d > cheio) recusa(`Desconto entre R$ 0 e ${reaisTexto(cheio)}.`, 'desconto')
        await cl.query(`UPDATE comanda_lancamento_itens SET desconto_cents = $2, desconto_motivo = $3 WHERE id = $1`, [linha.id, d, motivo])
        await registrar(cl, c, { comandaId: id, acao: 'desconto_item',
          descricao: `Desconto de ${reaisTexto(d)} em ${linha.nome} — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'mover_itens': {
        precisaCaixa(); precisaMotivo()
        const ids: string[] = (Array.isArray(b.itens) ? b.itens : []).map(String)
        if (!ids.length) recusa('Escolha os itens para mover.', 'itens')
        if (conta.situacao !== 'aberta') recusa('Só dá para mover itens de uma conta aberta.', 'situacao')
        const pagoOrigem = Number((await cl.query(`SELECT ${SQL_PAGO} AS pg FROM comandas c WHERE c.id = $1`, [id])).rows[0].pg)
        if (pagoOrigem > 0) recusa('Esta conta já tem pagamento. Anule o pagamento antes de mover itens.', 'ja_tem_pagamento')
        destinoId = await acharDestino(cl, c, b, id)
        const dest = (await cl.query(`SELECT * FROM comandas WHERE id = $1 FOR UPDATE`, [destinoId])).rows[0]
        if (dest.situacao !== 'aberta') recusa(`A conta ${dest.numero} não está aberta.`, 'destino_fechada')
        const movidos = (await cl.query(
          `UPDATE comanda_lancamento_itens SET comanda_id = $3
            WHERE comanda_id = $1 AND id = ANY($2::uuid[]) AND NOT cancelado
            RETURNING nome, quantidade, preco_cents`, [id, ids, destinoId])).rows
        if (!movidos.length) recusa('Nenhum item válido para mover.', 'itens')
        const lista = movidos.map((m: any) => `${m.quantidade}× ${m.nome}`).join(', ')
        await registrar(cl, c, { comandaId: id, acao: 'mover_saida',
          descricao: `Moveu para a conta ${dest.numero} (${dest.nome}): ${lista} — motivo: ${motivo}` })
        await registrar(cl, c, { comandaId: destinoId, acao: 'mover_entrada',
          descricao: `Recebeu da conta ${conta.numero} (${conta.nome}): ${lista} — motivo: ${motivo}` })
        break
      }
      case 'juntar': {
        // "pagar tudo junto": tudo desta conta passa pra outra; a pulseira desta continua
        // valendo e passa a lançar na outra
        precisaCaixa()
        if (!aberta) recusa('Só dá para juntar uma conta aberta.', 'nao_aberta')
        destinoId = await acharDestino(cl, c, b, id)
        const dest = (await cl.query(`SELECT * FROM comandas WHERE id = $1 FOR UPDATE`, [destinoId])).rows[0]
        if (dest.situacao !== 'aberta') recusa(`A conta ${dest.numero} não está aberta.`, 'destino_fechada')
        const pago = Number((await cl.query(`SELECT ${SQL_PAGO} AS p FROM comandas c WHERE c.id = $1`, [id])).rows[0].p)
        if (pago > 0) recusa('Esta conta já tem pagamento. Feche ela antes, ou anule o pagamento.', 'tem_pagamento')
        await cl.query(`UPDATE comanda_lancamento_itens SET comanda_id = $2 WHERE comanda_id = $1`, [id, destinoId])
        await cl.query(`UPDATE comanda_lancamentos SET comanda_id = $2 WHERE comanda_id = $1`, [id, destinoId])
        // as pulseiras desta conta passam a apontar pra conta que pagou
        const pulseiras = (await cl.query(`SELECT pulseira_id FROM comanda_vinculos WHERE comanda_id = $1 AND fim_em IS NULL`, [id])).rows
        await soltarPulseiras(cl, c, id, 'juntada')
        for (const p of pulseiras) {
          await cl.query(`INSERT INTO comanda_vinculos (org_id, comanda_id, pulseira_id, inicio_por) VALUES ($1,$2,$3,$4)`,
            [c.orgId, destinoId, p.pulseira_id, c.usuarioId])
        }
        // o desconto da conta que sai vai junto (antes sumia e o cliente pagava a mais) — auditoria 24/12/2026
        const descOrigem = Number(conta.desconto_cents ?? 0)
        if (descOrigem > 0) {
          await cl.query(`UPDATE comandas SET desconto_cents = desconto_cents + $2,
                             desconto_motivo = left(concat_ws(' + ', desconto_motivo, $3::text), 300) WHERE id = $1`,
            [destinoId, descOrigem, `da conta ${conta.numero}: ${conta.desconto_motivo ?? 'desconto'}`])
        }
        await cl.query(`UPDATE comandas SET situacao = 'juntada', juntada_em = $2, fechada_em = now(), fechada_por = $3, desconto_cents = 0 WHERE id = $1`,
          [id, destinoId, c.usuarioId])
        await registrar(cl, c, { comandaId: id, acao: 'juntar_saida', descricao: `Conta juntada na conta ${dest.numero} (${dest.nome}): tudo passou para lá.` })
        await registrar(cl, c, { comandaId: destinoId, acao: 'juntar_entrada',
          descricao: `Recebeu tudo da conta ${conta.numero} (${conta.nome}). A pulseira de ${conta.nome} agora lança aqui.` })
        break
      }
      case 'desconto_conta': {
        precisaMotivo()
        const g = await exigirGerente(c, b.pin)
        // em reais ou em % (25/12/2026, dono): a porcentagem é sobre o consumo de AGORA, com a conta travada
        const v = (await cl.query(`SELECT ${SQL_TOTAL_ITENS} AS consumo, ${SQL_PAGO} AS pago FROM comandas c WHERE c.id = $1`, [id])).rows[0]
        const pct = b.percentual == null ? null : Number(b.percentual)
        if (pct !== null && !(pct > 0 && pct <= 100)) recusa('A porcentagem vai de 1 a 100.', 'desconto')
        const d = pct === null ? Math.trunc(Number(b.descontoCents)) : Math.round(Number(v.consumo) * pct / 100)
        if (!Number.isInteger(d) || d < 0) recusa('Desconto inválido.', 'desconto')
        // aumentar o desconto nunca passa do que ainda falta (a conta ficaria devendo ao cliente)
        const maximo = Math.max(0, Number(v.consumo) - Number(v.pago))
        if (d > maximo && d > Number(conta.desconto_cents ?? 0)) recusa(`O desconto não pode passar de ${reaisTexto(maximo)}.`, 'desconto_alto', { maximoCents: maximo })
        await cl.query(`UPDATE comandas SET desconto_cents = $2, desconto_motivo = $3 WHERE id = $1`, [id, d, motivo])
        await registrar(cl, c, { comandaId: id, acao: 'desconto_conta', descricao: `Desconto na conta: ${reaisTexto(d)} — motivo: ${motivo}${nomeG(g)}` })
        break
      }

      /* ---------------------------------------------------------------- conta */
      case 'reabrir': {
        precisaMotivo()
        const g = await exigirGerente(c, b.pin)
        if (!['paga', 'paga_depois', 'nao_paga', 'cobrada', 'perdoada'].includes(conta.situacao)) recusa('Esta conta não está fechada.', 'nao_fechada')
        await cl.query(`UPDATE comandas SET situacao = 'aberta', fechada_em = NULL, fechada_por = NULL WHERE id = $1`, [id])
        await registrar(cl, c, { comandaId: id, acao: 'reabrir',
          descricao: `Conta reaberta (estava "${conta.situacao}") — motivo: ${motivo}${nomeG(g)}. Para lançar de novo, ligue uma pulseira a ela.` })
        break
      }
      case 'anular_pagamento': {
        precisaMotivo()
        const g = await exigirGerente(c, b.pin)
        const p = (await cl.query(`SELECT * FROM comanda_pagamentos WHERE id = $1 AND comanda_id = $2 AND NOT anulado`, [String(b.pagamentoId ?? ''), id])).rows[0]
        if (!p) recusa('Pagamento não encontrado.', 'pagamento')
        await cl.query(`UPDATE comanda_pagamentos SET anulado = true, anulado_em = now(), anulado_por = $2, anulado_motivo = $3 WHERE id = $1`,
          [p.id, c.usuarioId, motivo])
        // conta fechada que perde pagamento volta a ficar aberta (agora falta dinheiro nela)
        if (conta.situacao === 'paga' || conta.situacao === 'paga_depois') {
          await cl.query(`UPDATE comandas SET situacao = 'aberta', fechada_em = NULL, fechada_por = NULL WHERE id = $1`, [id])
        }
        await registrar(cl, c, { comandaId: id, acao: 'anular_pagamento',
          descricao: `Anulou o pagamento de ${reaisTexto(p.valor_cents)} (${p.forma}) — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'devolver_tudo':
      case 'tirar_venda': {
        /*
         * 25/12/2026 (pedido do dono): venda de TESTE (ou lançada errada) sai da conta de uma vez:
         * itens cancelados, pagamentos anulados e a conta continua fechada, em R$ 0. Nada é apagado.
         * Só no painel: as maquininhas todas são "gerente", e ali qualquer um receberia em dinheiro
         * e tiraria a venda.
         *
         * `devolver_tudo` (25/12/2026, dono: "a comanda era de um amigo, ele não paga nada"): o mesmo,
         * para a conta ABERTA com o cartão em uso: zera, fecha e libera o cartão.
         */
        const tudo = acao === 'devolver_tudo'
        precisaMotivo()
        if (c.maquininhaId || c.linkId) recusa(tudo ? 'Devolver a conta inteira só é feito no painel, pelo gerente.' : 'Tirar uma venda só é feito no painel, pelo gerente.', 'so_painel')
        const g = await exigirGerente(c, b.pin)
        if (tudo) {
          if (!aberta) recusa('Esta conta já foi fechada.', 'conta_fechada')
          // dinheiro que já entrou não volta sozinho: anula-se o pagamento antes, à vista de quem decide
          const jaPago = Number((await cl.query(`SELECT ${SQL_PAGO} AS p FROM comandas c WHERE c.id = $1`, [id])).rows[0].p)
          if (jaPago > 0) recusa(`Esta conta já tem ${reaisTexto(jaPago)} pago. Anule o pagamento antes de devolver tudo.`, 'tem_pagamento')
        } else if (!['aberta', 'paga', 'paga_depois'].includes(conta.situacao)) recusa('Esta conta não pode ser tirada.', 'situacao')
        if (!tudo && (await cl.query(`SELECT 1 FROM comanda_vinculos WHERE comanda_id = $1 AND fim_em IS NULL LIMIT 1`, [id])).rows[0]) {
          recusa('O cartão desta conta ainda está em uso. Cancele os itens um por um, ou feche a conta antes.', 'cartao_em_uso')
        }
        const itens = (await cl.query(
          `UPDATE comanda_lancamento_itens SET cancelado = true, cancelado_em = now(), cancelado_por = $2, cancelado_motivo = $3
            WHERE comanda_id = $1 AND NOT cancelado RETURNING nome, quantidade, preco_cents * quantidade - desconto_cents AS valor`, [id, c.usuarioId, motivo])).rows
        const pagos = (await cl.query(
          `UPDATE comanda_pagamentos SET anulado = true, anulado_em = now(), anulado_por = $2, anulado_motivo = $3
            WHERE comanda_id = $1 AND NOT anulado RETURNING forma, valor_cents`, [id, c.usuarioId, motivo])).rows
        if (!itens.length && !pagos.length) recusa(tudo ? 'Esta conta não tem nada lançado. É só fechar.' : 'Esta venda já foi tirada.', 'ja_tirada')
        await cl.query(
          `UPDATE comandas SET situacao = 'paga', desconto_cents = 0, fechada_em = COALESCE(fechada_em, now()), fechada_por = COALESCE(fechada_por, $2) WHERE id = $1`,
          [id, c.usuarioId])
        if (tudo) await soltarPulseiras(cl, c, id, 'paga') // a catraca deixa sair, como numa conta paga
        const devolvido = Math.max(itens.reduce((s: number, i: any) => s + Number(i.valor), 0) - Number(conta.desconto_cents ?? 0), 0)
        await registrar(cl, c, { comandaId: id, acao,
          descricao: `${tudo ? `Conta devolvida inteira, nada cobrado (−${reaisTexto(devolvido)}), cartão liberado` : 'Venda tirada da conta'}: ${itens.map((i: any) => `${i.quantidade}× ${i.nome}`).join(', ') || 'sem itens'}`
            + `${pagos.length ? ` · ${pagos.map((p: any) => `${p.forma} ${reaisTexto(Number(p.valor_cents))}`).join(' + ')} anulado` : ''} — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'forma_pagamento': {
        // marcou "débito" e era "crédito": troca a forma sem mexer no valor
        precisaCaixa(); precisaMotivo()
        const nova = String(b.forma ?? '')
        if (!['dinheiro', 'pix', 'debito', 'credito'].includes(nova)) recusa('Forma inválida.', 'forma')
        pixSoPeloQr(c, [nova])
        const p = (await cl.query(`SELECT * FROM comanda_pagamentos WHERE id = $1 AND comanda_id = $2 AND NOT anulado`, [String(b.pagamentoId ?? ''), id])).rows[0]
        if (!p) recusa('Pagamento não encontrado.', 'pagamento')
        await cl.query(`UPDATE comanda_pagamentos SET forma = $2, recebido_cents = CASE WHEN $2 = 'dinheiro' THEN recebido_cents END WHERE id = $1`, [p.id, nova])
        await registrar(cl, c, { comandaId: id, acao: 'forma_pagamento',
          descricao: `Pagamento de ${reaisTexto(p.valor_cents)}: forma ${p.forma} → ${nova} — motivo: ${motivo}` })
        break
      }
      case 'perdoar': {
        precisaMotivo()
        const g = await exigirGerente(c, b.pin)
        if (!['nao_paga', 'cobrada', 'aberta'].includes(conta.situacao)) recusa('Só dá para perdoar uma conta não paga.', 'situacao')
        await cl.query(`UPDATE comandas SET situacao = 'perdoada', encerrada_em = now(), encerrada_por = $2, encerrada_motivo = $3,
                               fechada_em = COALESCE(fechada_em, now()) WHERE id = $1`, [id, c.usuarioId, motivo])
        await soltarPulseiras(cl, c, id, 'encerrada')
        await registrar(cl, c, { comandaId: id, acao: 'perdoar', descricao: `Conta perdoada (não será cobrada) — motivo: ${motivo}${nomeG(g)}` })
        break
      }
      case 'limite': {
        const g = await exigirGerente(c, b.pin)
        const novo = Math.trunc(Number(b.limiteCents))
        if (!Number.isInteger(novo) || novo < 0) recusa('Limite inválido.', 'limite')
        // mesma regra do Ajustar limite: nunca abaixo do que já foi gasto (auditoria 24/12/2026)
        const gasto = Number((await cl.query(`SELECT ${SQL_TOTAL} AS t FROM comandas c WHERE c.id = $1`, [id])).rows[0]?.t ?? 0)
        if (novo > 0 && novo < gasto) recusa(`O limite não pode ficar abaixo do que já foi gasto (${reaisTexto(gasto)}).`, 'abaixo_do_gasto')
        await cl.query(`UPDATE comandas SET limite_cents = $2 WHERE id = $1`, [id, novo])
        await registrar(cl, c, { comandaId: id, acao: 'limite',
          descricao: `Limite ${reaisTexto(conta.limite_cents)} → ${novo ? reaisTexto(novo) : 'sem limite'}${nomeG(g)}` })
        break
      }
      case 'menor': {
        precisaCaixa()
        const menor = !!b.menor
        await cl.query(`UPDATE comandas SET menor_de_idade = $2 WHERE id = $1`, [id, menor])
        await registrar(cl, c, { comandaId: id, acao: 'menor', descricao: menor ? 'Marcada como pulseira de MENOR (sem itens +18)' : 'Deixou de ser pulseira de menor' })
        break
      }
      case 'dados': {
        precisaCaixa()
        const nome = texto(b.nome, 120)
        if (!nome) recusa('O nome não pode ficar vazio.', 'nome')
        const obs = texto(b.observacao, 300)
        await cl.query(`UPDATE comandas SET nome = $2, observacao = $3 WHERE id = $1`, [id, nome, obs])
        await registrar(cl, c, { comandaId: id, acao: 'dados', descricao: `Dados editados: nome "${conta.nome}" → "${nome}"${obs !== conta.observacao ? ' (observação mudou)' : ''}` })
        break
      }

      /* ---------------------------------------------------------------- pulseira */
      case 'trocar_pulseira': {
        // perdeu a pulseira: bloqueia a velha e liga uma nova na MESMA conta (nada se perde)
        precisaCaixa()
        if (conta.situacao !== 'aberta') recusa('Só dá para ligar pulseira em conta aberta. Reabra a conta antes.', 'nao_aberta')
        const uid = uidLimpo(b.uid)
        if (!uid) recusa('Encoste a pulseira nova no leitor.', 'sem_pulseira')
        const perdida = b.perdida !== false
        let pu = (await cl.query(`SELECT * FROM comanda_pulseiras WHERE org_id = $1 AND uid = $2 FOR UPDATE`, [c.orgId, uid])).rows[0]
        if (!pu) {
          pu = (await cl.query(`INSERT INTO comanda_pulseiras (org_id, uid, criado_por) VALUES ($1,$2,$3) RETURNING *`, [c.orgId, uid, c.usuarioId])).rows[0]
        }
        if (pu.bloqueada || pu.descartada) recusa('A pulseira nova está bloqueada. Use outra.', 'bloqueada')
        const usando = (await cl.query(
          `SELECT v.comanda_id, v.inicio_em > now() - interval '5 minutes' AND EXISTS (
                    SELECT 1 FROM comanda_vinculos a WHERE a.comanda_id = v.comanda_id AND a.fim_em = v.inicio_em) AS agora
             FROM comanda_vinculos v WHERE v.pulseira_id = $1 AND v.fim_em IS NULL`, [pu.id])).rows[0]
        // a troca já tinha sido feita e só a resposta se perdeu (toque repetido, internet fraca): está certo
        if (usando?.comanda_id === id && usando.agora) break
        if (usando?.comanda_id === id) recusa('Este é o cartão que a conta já usa. Encoste um cartão novo.', 'mesmo_cartao')
        if (usando) recusa('A pulseira nova já está em outra conta.', 'em_uso')
        const velhas = (await cl.query(
          `SELECT v.pulseira_id, pu.uid FROM comanda_vinculos v JOIN comanda_pulseiras pu ON pu.id = v.pulseira_id
            WHERE v.comanda_id = $1 AND v.fim_em IS NULL`, [id])).rows
        await soltarPulseiras(cl, c, id, perdida ? 'perdida' : 'trocada')
        if (perdida) {
          for (const v of velhas) {
            await cl.query(`UPDATE comanda_pulseiras SET bloqueada = true, motivo = $2 WHERE id = $1`,
              [v.pulseira_id, `perdida na conta ${conta.numero}`])
          }
        }
        await cl.query(`INSERT INTO comanda_vinculos (org_id, comanda_id, pulseira_id, inicio_por) VALUES ($1,$2,$3,$4)`,
          [c.orgId, id, pu.id, c.usuarioId])
        await registrar(cl, c, { comandaId: id, acao: 'trocar_pulseira',
          descricao: velhas.length
            ? `Pulseira ${velhas.map((v: any) => v.uid).join(', ')} ${perdida ? 'PERDIDA e bloqueada' : 'trocada'}; nova pulseira ${uid}`
            : `Pulseira ${uid} ligada à conta` })
        break
      }

      default:
        recusa('Correção desconhecida.', 'acao')
    }
  })

  return {
    conta: await resumoDaComanda(c.orgId, id),
    destino: destinoId ? await resumoDaComanda(c.orgId, destinoId) : null,
  }
})

/** A conta de destino: pelo id, pelo número ou pela pulseira encostada. */
async function acharDestino(cl: PoolClient, c: ContextoDaComanda, b: Corpo, origem: string): Promise<string> {
  let id: string | null = null
  if (b.destinoId) {
    id = (await cl.query(`SELECT id FROM comandas WHERE org_id = $1 AND id::text = $2`, [c.orgId, String(b.destinoId)])).rows[0]?.id ?? null
  } else if (b.destinoNumero) {
    id = (await cl.query(`SELECT id FROM comandas WHERE org_id = $1 AND numero = $2`, [c.orgId, Number(b.destinoNumero)])).rows[0]?.id ?? null
  } else if (b.destinoUid) {
    const uid = uidLimpo(b.destinoUid)
    id = (await cl.query(
      `SELECT v.comanda_id FROM comanda_vinculos v JOIN comanda_pulseiras pu ON pu.id = v.pulseira_id
        WHERE pu.org_id = $1 AND pu.uid = $2 AND v.fim_em IS NULL`, [c.orgId, uid])).rows[0]?.comanda_id ?? null
  }
  if (!id) recusa('Conta de destino não encontrada. Encoste a pulseira dela ou digite o número.', 'destino')
  id = await contaFinal(cl, c.orgId, id!)
  if (id === origem) recusa('A conta de destino é a mesma conta.', 'mesma')
  return id
}

