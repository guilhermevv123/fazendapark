package br.com.conquistapark.comandas;

import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.os.Bundle;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * NFC do próprio tablet (Comandas, 055). Com o app aberto, toda pulseira encostada no tablet vira
 * o evento "pulseira" com o UID em hexadecimal, na ordem em que o Android entrega
 * (Tag.getId()). A conversão pro número do leitor USB (10 dígitos) é feita no JavaScript
 * (src/nfc.ts), onde dá pra ajustar a ordem dos bytes sem gerar outro APK.
 *
 * Usa o "reader mode": enquanto o app está na frente, o Android não abre outro app nem toca o
 * som dele ao ler a pulseira.
 */
@CapacitorPlugin(name = "LeitorNfc")
public class LeitorNfcPlugin extends Plugin {

    private NfcAdapter adaptador;
    private boolean naFrente = false;
    private final android.os.Handler relogio = new android.os.Handler(android.os.Looper.getMainLooper());
    /** última pulseira entregue e quando foi vista pela última vez (segurada perto conta como vista) */
    private String ultimoHex = "";
    private long ultimoVisto = 0;
    /** mesma pulseira vista de novo antes disso = ainda é a mesma encostada (não entrega de novo) */
    private static final long MESMA_ENCOSTADA_MS = 1500;
    /** religa a escuta de tempos em tempos: o chip da maquininha às vezes "prende" e para de procurar */
    private static final long RELIGAR_A_CADA_MS = 15000;
    private final Runnable vigia = new Runnable() {
        @Override public void run() {
            if (!naFrente) return;
            religar();
            relogio.postDelayed(this, RELIGAR_A_CADA_MS);
        }
    };

    @Override
    public void load() {
        adaptador = NfcAdapter.getDefaultAdapter(getContext());
    }

    /** { existe: o tablet tem NFC, ligado: o NFC está ligado nas configurações do Android } */
    @PluginMethod
    public void estado(PluginCall call) {
        JSObject r = new JSObject();
        r.put("existe", adaptador != null);
        r.put("ligado", adaptador != null && adaptador.isEnabled());
        call.resolve(r);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        naFrente = true;
        ligar();
        relogio.removeCallbacks(vigia);
        relogio.postDelayed(vigia, RELIGAR_A_CADA_MS);
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        naFrente = false;
        relogio.removeCallbacks(vigia);
        desligar();
    }

    /*
     * 19/12/2026 (APK 1.18): "encosto 15, 20 vezes e nada". Duas causas no chip NFC da TSG810:
     *  1. procurava 4 tipos de cartão (A, B, F, V) em rodízio: a pulseira (Mifare, tipo A) só era
     *     procurada 1/4 do tempo, e uma encostada rápida passava sem ser vista. Agora só tipo A.
     *  2. depois de uma leitura o chip fica "segurando" a pulseira (checagem de presença) e, às
     *     vezes, não percebe que ela saiu: para de procurar e nenhuma outra encostada funciona.
     *     Agora, depois de cada leitura, a escuta é desligada e religada (o chip solta a pulseira
     *     e volta a procurar), e um vigia religa a cada 15 s por garantia.
     */
    private void ligar() {
        if (adaptador == null || !adaptador.isEnabled() || getActivity() == null) return;
        int tipos = NfcAdapter.FLAG_READER_NFC_A
                | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS;
        Bundle opcoes = new Bundle();
        opcoes.putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 1000);
        try {
            adaptador.enableReaderMode(getActivity(), this::lida, tipos, opcoes);
        } catch (Exception ignorado) { }
    }

    private void desligar() {
        if (adaptador == null || getActivity() == null) return;
        try { adaptador.disableReaderMode(getActivity()); } catch (Exception ignorado) { }
    }

    private void religar() {
        if (!naFrente) return;
        desligar();
        ligar();
    }

    /** número digitado pelo leitor USB (teclado), juntado na MainActivity */
    public void leituraUsb(String numero) {
        JSObject dado = new JSObject();
        dado.put("numero", numero);
        notifyListeners("leitorUsb", dado);
    }

    private void lida(Tag tag) {
        byte[] id = tag.getId();
        if (id == null || id.length == 0) return;
        StringBuilder hex = new StringBuilder();
        for (byte b : id) hex.append(String.format("%02X", b));
        String h = hex.toString();
        long agora = android.os.SystemClock.uptimeMillis();
        boolean mesma = h.equals(ultimoHex) && agora - ultimoVisto < MESMA_ENCOSTADA_MS;
        ultimoHex = h;
        ultimoVisto = agora;
        // solta a pulseira e volta a procurar (na thread principal, fora do aviso do chip)
        relogio.postDelayed(this::religar, 300);
        if (mesma) return; // ainda é a mesma encostada (segurou perto): não lê de novo
        Log.i("LeitorNfc", "pulseira " + h + " ouvintes=" + hasListeners("pulseira"));
        JSObject dado = new JSObject();
        dado.put("hex", h);
        notifyListeners("pulseira", dado);
    }
}
