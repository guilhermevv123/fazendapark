"""
Diário remoto da ponte: tudo o que acontece na portaria vai para o sistema, para ver e
resolver de longe (tela Catraca do painel, `/admin/catraca`).

  - `DiarioRemoto` é um handler do `logging`: cada linha de log (info, aviso, erro) vira uma
    linha do diário, com um id próprio (reenviar não duplica no sistema);
  - as linhas ficam em memória e em disco (`diario-pendente.json`) até o sistema confirmar:
    sem internet, nada se perde (guarda até 5.000; passando disso, descarta as mais velhas);
  - quem chama `log.info(..., extra={"tipo": ..., "catraca": ..., "dados": {...}})` dá mais
    detalhe para a tela; sem `extra`, o tipo sai do nome do logger.

Também aqui: `evento_do_dia`, que escolhe sozinho o evento certo para a catraca.
Só biblioteca padrão.
"""
import json
import logging
import os
import threading
import time
import traceback
import uuid
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

MAX_GUARDADAS = 5000
LOTE = 200


class DiarioRemoto(logging.Handler):
    def __init__(self, pasta, nivel=logging.INFO):
        super().__init__(nivel)
        self.arquivo = Path(pasta) / "diario-pendente.json"
        self._trava_fila = threading.Lock()
        self.linhas = deque(maxlen=MAX_GUARDADAS)
        self._sujo = False
        self._gravado_em = 0.0
        try:
            antigas = json.loads(self.arquivo.read_text(encoding="utf-8"))
            if isinstance(antigas, list):
                self.linhas.extend(antigas[-MAX_GUARDADAS:])
        except Exception:
            pass

    # ------------------------------------------------------------ entrada (logging)
    def emit(self, record):
        if record.name.endswith(".diario"):  # o próprio diário não se registra (evita laço)
            return
        try:
            nivel = "erro" if record.levelno >= logging.ERROR else "aviso" if record.levelno >= logging.WARNING else "info"
            tipo = getattr(record, "tipo", None) or (record.name.split(".")[-1] if "." in record.name else "ponte")
            dados = getattr(record, "dados", None)
            dados = dict(dados) if isinstance(dados, dict) else ({} if dados is None else {"valor": str(dados)})
            if record.exc_info:
                dados["erro"] = "".join(traceback.format_exception(*record.exc_info))[-4000:]
            dados = json.loads(json.dumps(dados, default=str))  # só o que vira JSON
            linha = {
                "id": uuid.uuid4().hex,
                "nivel": nivel,
                "tipo": str(tipo)[:40],
                "catraca": (str(getattr(record, "catraca", "")) or None),
                "mensagem": (record.getMessage() or "-")[:2000],
                "dados": dados or None,
                "em": datetime.fromtimestamp(record.created, timezone.utc).isoformat(),
            }
            with self._trava_fila:
                self.linhas.append(linha)
                self._sujo = True
            self.gravar(forcar=nivel != "info")
        except Exception:
            self.handleError(record)

    def gravar(self, forcar=False):
        """Guarda em disco (no máximo a cada 5 s, ou já, se for aviso/erro)."""
        if not self._sujo or (not forcar and time.time() - self._gravado_em < 5):
            return
        with self._trava_fila:
            copia = list(self.linhas)
            self._sujo = False
        self._gravado_em = time.time()
        try:
            tmp = self.arquivo.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(copia, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.arquivo)
        except OSError:
            pass

    # ------------------------------------------------------------ saída (para o sistema)
    def __len__(self):
        with self._trava_fila:
            return len(self.linhas)

    def proximo_lote(self):
        with self._trava_fila:
            return [self.linhas[i] for i in range(min(LOTE, len(self.linhas)))]

    def confirmar(self, lote):
        """O sistema recebeu: tira essas linhas (só as que ainda estão no começo)."""
        ids = {l["id"] for l in lote}
        with self._trava_fila:
            while self.linhas and self.linhas[0]["id"] in ids:
                self.linhas.popleft()
            self._sujo = True
        self.gravar(forcar=True)


def _data(iso):
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


def evento_do_dia(eventos, preferido=None, agora=None):
    """Escolhe o evento da catraca sem ninguém precisar clicar.

    1. o que está acontecendo agora (começou e ainda não terminou);
    2. o que começa hoje (data local deste computador);
    3. o que foi escolhido da última vez, se ainda está na lista;
    4. o próximo a começar.
    Devolve o dicionário do evento, ou None se a lista estiver vazia.
    """
    if not eventos:
        return None
    agora = agora or datetime.now(timezone.utc)
    hoje = agora.astimezone().date()
    acontecendo, de_hoje = [], []
    for e in eventos:
        ini, fim = _data(e.get("inicio")), _data(e.get("fim"))
        if ini and ini <= agora and (fim is None or fim >= agora):
            acontecendo.append(e)
        elif ini and ini.astimezone().date() == hoje:
            de_hoje.append(e)
    for grupo in (acontecendo, de_hoje):
        if grupo:
            return next((e for e in grupo if e.get("id") == preferido), grupo[0])
    escolhido = next((e for e in eventos if e.get("id") == preferido), None)
    if escolhido:
        return escolhido
    futuros = [e for e in eventos if (_data(e.get("inicio")) or agora) >= agora]
    return futuros[0] if futuros else eventos[0]
