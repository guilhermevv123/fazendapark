/**
 * POST /api/comandas/vender-ingresso — Abrir conta → Comprar ingresso, na maquininha (20/12/2026,
 * pedido do dono: "na hora que ela compra, sai o QR impresso, vai pro WhatsApp dela e já entrega
 * o cartão; tudo vinculado ao CPF").
 *
 * A venda é a do BALCÃO do painel (`venderNoBalcao`): mesmas travas, ingresso emitido
 * no mesmo commit, dinheiro no relatório da bilheteria. O que muda é só de onde vem o caixa:
 *   - cada maquininha vira um ponto de venda do evento ("Maquininha <nome>"), criado na 1ª venda;
 *   - o caixa desse ponto abre sozinho (fundo zero) e é fechado no painel, como os outros.
 * SEM nome nem CPF (25/12/2026, dono: "já vai fazer na hora de pegar o cartão"): o ingresso é o papel
 * da venda e a tela pede só o telefone (opcional). Maquininha com a tela antiga ainda manda o
 * comprador: aí os dados são conferidos e usados como antes (titular no ingresso, link no WhatsApp).
 *
 * `entrarAgora` (25/12/2026, dono: "a moça está vendendo e lendo o QR; entrar como vendido já"): a
 * venda já dá a entrada, pela MESMA decisão da portaria (`validarNaPorta`: trava, livro, log). Cada
 * ingresso volta com `entrou`; o que a porta não deixa entrar agora (outro dia, fora do horário)
 * volta `entrou: false` e a tela imprime o QR dele. A tela antiga não manda isto: segue lendo o QR.
 *
 * PIX (25/12/2026, dono): na maquininha só pelo QR Code (`/api/comandas/pix`, `{ ingresso }`), que
 * grava a venda quando o Asaas confirma. Aqui o Pix é recusado. As regras moram em
 * `utils/venda-de-ingresso.ts`, as mesmas para os dois caminhos.
 */
import { exigirFuncao, pixSoPeloQr } from '../../utils/comandas'
import { entregarIngressos, venderIngressoNaMaquininha, type CorpoDaVendaDeIngresso } from '../../utils/venda-de-ingresso'

export default defineEventHandler(async (event) => {
  const c = exigirFuncao(event, 'abrir')
  const b = ((await readBody<CorpoDaVendaDeIngresso>(event)) ?? {}) as CorpoDaVendaDeIngresso
  pixSoPeloQr(c, [String(b.forma ?? '')])
  const recibo = await venderIngressoNaMaquininha(event, c, b)
  return entregarIngressos(c, String(b.eventoId), recibo, b)
})
