# Ponte Conquista Park (programa oficial das catracas)

Programa do computador da portaria. Ele fala com as catracas Topdata (Fit 4 / linha Catraca 4)
pelo cabo de rede e pergunta ao sistema se cada pulseira pode passar.

- **Entrada:** só quem tem ingresso válido para hoje.
- **Saída:** só depois que o balcão deu baixa na comanda (paga ou sem consumo).
- **Sem internet:** a entrada segue pela lista guardada, renovada a cada 30 s. A saída só abre pelo
  gerente (PIN + motivo). Tudo é enviado ao sistema quando a internet volta.
- **Sem o computador:** a catraca entra sozinha no modo offline com a lista vazia. Ninguém passa
  sem o gerente, e o visor mostra "SEM SISTEMA / CHAME O GERENTE".

## O que precisa ter

1. Computador com Windows 10 ou 11, ligado na mesma rede das catracas, com IP fixo.
2. `EasyInner.dll`, que vem no kit de programação da Topdata (pedir a quem vendeu a catraca).
   Copie para a pasta do programa.
3. .NET Framework 3.5 ligado no Windows (Painel de Controle → Recursos do Windows).
4. Um usuário só da portaria no sistema, com perfil **portaria**, criado pelo painel. Esse
   usuário só consegue usar a catraca e não tem acesso ao resto do sistema.

## Instalar (uma vez)

1. Copie a pasta `PonteCatraca` para o computador da portaria.
2. Clique com o botão direito em `instalar.ps1` → **Executar com o PowerShell**, como administrador.
   O instalador:
   - copia o programa para `C:\PonteCatraca`;
   - libera a porta 3570 no firewall;
   - cria o atalho na área de trabalho;
   - faz o programa abrir sozinho com o Windows;
   - impede o computador de dormir.
3. Abra `C:\PonteCatraca\config.json` no Bloco de Notas e preencha:
   - `servidor`: endereço do sistema (https://...)
   - `pin_gerente`: o PIN do gerente (troque o que vem de exemplo)
   - `catracas`: o número (Inner) e o sentido de cada catraca (`entrada`, `saida` ou `ambos`)
4. Abra o programa, digite o login e a senha da portaria, clique em **Conectar** e escolha o evento.
   A senha fica guardada protegida pelo Windows e só abre neste computador, neste usuário.

## Configurar cada catraca (no menu da própria catraca)

- Modo: **online**, comunicação TCP/IP.
- IP do servidor: o IP do computador da portaria. Porta: **3570**.
- Número do Inner: 1, 2... (o mesmo do `config.json`).
- A Topdata é que se conecta no computador, e não o contrário.

## Conferir na bancada, com a catraca de verdade

| O que | Onde mexer |
|---|---|
| Tipo do leitor (125 kHz ou Mifare) | `tipo_leitor` |
| Quantos dígitos chegam da pulseira | `digitos_cartao` (o que a catraca lê) e `digitos_uid` (o que o sistema guarda) |
| O número da pulseira na catraca não bate com o do tablet/caixa | `formato_uid`: `decimal` (padrão), `decimal_invertido`, `hex` ou `hex_invertido`. Teste: leia a mesma pulseira no caixa e na catraca e compare o número no histórico da ponte |
| Se o giro libera para o lado certo | `invertida` da catraca |
| Tempo para girar | `segundos_giro` |
| Em quanto tempo ela vai pro offline sem o computador | `offline_apos_segundos` |

Teste: encostar uma pulseira com ingresso deve liberar a entrada. Uma pulseira sem baixa deve
mostrar "PASSE NO BALCAO" na saída. Puxar o cabo de rede deve mostrar "SEM SISTEMA" na catraca
em até 10 s.

## Modo simulado (sem catraca)

Com `"modo": "simulado"` no `config.json`, o programa desenha as catracas na tela, com campo para
"aproximar" pulseira e opções para cabo solto, desistência e queda de internet. Serve para treinar
e testar sem o aparelho.

## Arquivos que o programa cria na pasta

- `ponte.log`: tudo o que aconteceu (erros também). Mandar este arquivo se algo der errado.
- `pendentes.json`: passagens feitas sem internet, esperando envio. Não apague.
- `lista-offline.json`: a última lista de quem pode entrar.

## Para quem programa

- **Montar o .exe:** rode `construir.ps1`. O Python precisa ser de 32 bits, porque a DLL da Topdata é 32 bits.
- **Testes:** com o sistema local na porta 3105, rode `python testes/teste_ponte.py`.
- **Arquivos:**
  - `topdata.py`: driver da DLL e máquina de estados das catracas.
  - `nucleo.py`: conversa com o sistema, fila sem internet e lista.
  - `ponte.pyw`: a tela.
