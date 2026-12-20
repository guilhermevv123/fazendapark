package br.com.conquistapark.comandas;

import android.Manifest;
import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // o NFC do tablet (leitura de pulseira); registrado ANTES do super, como pede o Capacitor
        registerPlugin(LeitorNfcPlugin.class);
        // a impressora da maquininha (via de consumo, APK 1.19), pelo serviço de impressão do Android
        registerPlugin(ImpressoraPlugin.class);
        // atualiza o próprio APK pelo Wi-Fi (1.21): baixa e abre o instalador do Android
        registerPlugin(AtualizadorPlugin.class);
        super.onCreate(savedInstanceState);
        // a tela não apaga no meio do atendimento
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // Câmera (Ler QR do ingresso): pede a permissão do Android já ao abrir. Pedida só de dentro
        // da página (getUserMedia), na TSG810 o "Permitir" travava e não gravava (14/12/2026).
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] { Manifest.permission.CAMERA }, 41);
        }
        gravarSessao.run();
        /*
         * Botão de voltar do Android (15/12/2026, pedido do dono): fechava o app. Agora ele só avisa
         * a página ("voltarAndroid") e ela volta um passo: fecha janela aberta → passo anterior da
         * tela → menu. No menu (e no login) não faz nada: a maquininha é interna e fica no app.
         */
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                try { getBridge().triggerWindowJSEvent("voltarAndroid"); } catch (Exception ignorado) { }
            }
        });
    }

    /*
     * O login é um cookie do WebView, e o Android só grava cookie no disco de tempos em tempos.
     * Se o app cai logo depois de entrar, a pessoa tinha que logar de novo (TSG810, 14/12/2026).
     * Grava a cada 3 s e ao sair da tela.
     */
    private final Handler relogio = new Handler(Looper.getMainLooper());
    private final Runnable gravarSessao = new Runnable() {
        @Override public void run() {
            try { CookieManager.getInstance().flush(); } catch (Exception ignorado) { }
            relogio.postDelayed(this, 3000);
        }
    };

    @Override
    public void onPause() {
        try { CookieManager.getInstance().flush(); } catch (Exception ignorado) { }
        soltarWifi();
        super.onPause();
    }

    @Override
    public void onResume() {
        super.onResume();
        segurarWifi();
    }

    /*
     * Wi-Fi sempre acordado com o app na frente (1.23, 20/12/2026, dono: "as maquininhas estão
     * toda hora desconectando do Wi-Fi"). Sem isto o Android põe o Wi-Fi em economia de energia
     * entre um uso e outro: a resposta demora, uma chamada se perde e aparece "Sem internet".
     * A trava vale só enquanto o app está aberto na tela (sai no onPause).
     */
    private WifiManager.WifiLock travaWifi;

    private void segurarWifi() {
        try {
            if (travaWifi == null) {
                WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wifi == null) return;
                int modo = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                travaWifi = wifi.createWifiLock(modo, "ComandasConquistaPark");
                travaWifi.setReferenceCounted(false);
            }
            if (!travaWifi.isHeld()) travaWifi.acquire();
        } catch (Exception ignorado) { }
    }

    private void soltarWifi() {
        try { if (travaWifi != null && travaWifi.isHeld()) travaWifi.release(); } catch (Exception ignorado) { }
    }

    /*
     * Leitor de pulseira USB (o "IC Reader" espetado na maquininha). Ele é um TECLADO: digita o
     * número da pulseira e aperta Enter. Se essas teclas chegassem na página, o WebView antigo
     * da maquininha (Android 7) entrega tecla "Unidentified", digita o número no campo que
     * estiver com foco e às vezes abre/fecha o teclado da tela. Por isso as teclas de qualquer
     * teclado FÍSICO (nunca o teclado da tela) param aqui: os números se juntam e, no Enter,
     * viram uma leitura de pulseira, entregue pelo plugin (evento "leitorUsb").
     */
    private final StringBuilder digitado = new StringBuilder();
    private long ultimaTecla = 0;
    private static final long PAUSA_MAXIMA_MS = 400;

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        InputDevice aparelho = e.getDevice();
        boolean fisico = aparelho != null && !aparelho.isVirtual() && e.getDeviceId() > 0
                && (aparelho.getSources() & InputDevice.SOURCE_KEYBOARD) == InputDevice.SOURCE_KEYBOARD;
        int k = e.getKeyCode();
        boolean enter = k == KeyEvent.KEYCODE_ENTER || k == KeyEvent.KEYCODE_NUMPAD_ENTER;
        char c = (char) e.getUnicodeChar(0);
        // números do teclado numérico chegam sem caractere quando o Num Lock está desligado
        if (k >= KeyEvent.KEYCODE_NUMPAD_0 && k <= KeyEvent.KEYCODE_NUMPAD_9) c = (char) ('0' + (k - KeyEvent.KEYCODE_NUMPAD_0));
        if (k >= KeyEvent.KEYCODE_0 && k <= KeyEvent.KEYCODE_9) c = (char) ('0' + (k - KeyEvent.KEYCODE_0));
        boolean caractere = Character.isLetterOrDigit(c) && c < 128;
        if (!fisico || !(enter || caractere)) return super.dispatchKeyEvent(e);

        if (e.getAction() == KeyEvent.ACTION_DOWN) {
            long agora = SystemClock.uptimeMillis();
            if (agora - ultimaTecla > PAUSA_MAXIMA_MS) digitado.setLength(0);
            ultimaTecla = agora;
            if (enter) {
                String numero = digitado.toString();
                digitado.setLength(0);
                if (numero.length() >= 4 && numero.length() <= 24) entregar(numero);
            } else if (digitado.length() < 30) {
                digitado.append(c);
            }
        }
        return true; // nem a página nem o teclado da tela recebem a tecla do leitor
    }

    private void entregar(String numero) {
        try {
            PluginHandle h = getBridge().getPlugin("LeitorNfc");
            if (h != null) ((LeitorNfcPlugin) h.getInstance()).leituraUsb(numero);
        } catch (Exception ignorado) { }
    }
}
