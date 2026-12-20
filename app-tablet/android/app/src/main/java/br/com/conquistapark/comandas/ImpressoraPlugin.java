package br.com.conquistapark.comandas;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.Build;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.util.Base64;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.io.OutputStream;
import java.util.UUID;

/**
 * Impressora da maquininha.
 *
 * 1.19 (19/12/2026): `imprimir` manda o HTML da via pro serviço de impressão do Android (abre a
 * janelinha de impressão). Fica como plano B.
 *
 * 1.20 (20/12/2026, pedido do dono: "clicou em imprimir, já imprime"): `enviar` fala direto com a
 * impressora Bluetooth virtual que a própria TSG810 expõe, como diz o "TSG810 - Manual do
 * desenvolvedor" do portal da Gertec (seção "Impressora via Bluetooth"): dispositivo
 * "InnerPrinter", endereço 00:11:22:33:44:55, RFCOMM no UUID fa87c0d0-afac-11de-8a39-0800200c9a66,
 * comandos ESC/POS. Sem o SDK (.jar) da Gertec. A página já manda os bytes ESC/POS prontos (a via
 * vira imagem lá, com a logo), então mudar o layout não pede APK novo.
 */
@CapacitorPlugin(
    name = "Impressora",
    permissions = { @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT }) }
)
public class ImpressoraPlugin extends Plugin {
    private static final String NOME_INTERNA = "InnerPrinter";
    private static final String ENDERECO_INTERNA = "00:11:22:33:44:55";
    private static final UUID UUID_INTERNA = UUID.fromString("fa87c0d0-afac-11de-8a39-0800200c9a66");
    /** uma impressão por vez; a conexão fica aberta entre uma via e outra (reconecta se cair) */
    private static final Object TRAVA = new Object();
    private BluetoothSocket conexao;
    private OutputStream saida;

    private boolean precisaPermissao() {
        return Build.VERSION.SDK_INT >= 31 && getPermissionState("bluetooth") != PermissionState.GRANTED;
    }

    /** Manda bytes ESC/POS (base64 em `dados`) direto pra impressora interna, sem janela nenhuma. */
    @PluginMethod
    public void enviar(PluginCall call) {
        if (precisaPermissao()) { requestPermissionForAlias("bluetooth", call, "depoisDaPermissao"); return; }
        enviarAgora(call);
    }

    @PermissionCallback
    private void depoisDaPermissao(PluginCall call) {
        if (precisaPermissao()) { call.reject("Sem permissão de Bluetooth: toque em Permitir para a maquininha imprimir."); return; }
        enviarAgora(call);
    }

    private void enviarAgora(final PluginCall call) {
        final String b64 = call.getString("dados");
        if (b64 == null || b64.isEmpty()) { call.reject("Nada para imprimir."); return; }
        final byte[] dados;
        try { dados = Base64.decode(b64, Base64.DEFAULT); } catch (Exception e) { call.reject("Via inválida."); return; }
        new Thread(() -> {
            synchronized (TRAVA) {
                String erro = null;
                for (int tentativa = 0; tentativa < 2; tentativa++) {
                    try {
                        OutputStream out = conectar();
                        for (int i = 0; i < dados.length; i += 512) {
                            out.write(dados, i, Math.min(512, dados.length - i));
                            out.flush();
                            Thread.sleep(4);
                        }
                        call.resolve();
                        return;
                    } catch (Exception e) {
                        erro = e.getMessage();
                        fechar(); // conexão velha caída: a 2ª tentativa abre outra
                    }
                }
                call.reject(erro == null || erro.isEmpty() ? "A impressora não respondeu." : erro);
            }
        }).start();
    }

    @SuppressLint("MissingPermission")
    private OutputStream conectar() throws Exception {
        if (saida != null && conexao != null && conexao.isConnected()) return saida;
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        if (ad == null) throw new IOException("Esta maquininha não tem Bluetooth para a impressora.");
        if (!ad.isEnabled()) {
            // a impressora interna é Bluetooth: liga sozinho onde o Android deixa (até o 12)
            if (Build.VERSION.SDK_INT < 33) {
                try { ad.enable(); } catch (Exception ignorado) { }
                for (int i = 0; i < 30 && !ad.isEnabled(); i++) Thread.sleep(200);
            }
            if (!ad.isEnabled()) throw new IOException("O Bluetooth está desligado: ligue o Bluetooth da maquininha e toque em Imprimir de novo.");
        }
        BluetoothDevice disp = null;
        try {
            for (BluetoothDevice d : ad.getBondedDevices()) {
                if (NOME_INTERNA.equals(d.getName()) || ENDERECO_INTERNA.equalsIgnoreCase(d.getAddress())) { disp = d; break; }
            }
        } catch (Exception ignorado) { }
        if (disp == null) disp = ad.getRemoteDevice(ENDERECO_INTERNA);
        try { ad.cancelDiscovery(); } catch (Exception ignorado) { }
        BluetoothSocket s = disp.createRfcommSocketToServiceRecord(UUID_INTERNA);
        try { s.connect(); } catch (IOException e) {
            try { s.close(); } catch (Exception ignorado) { }
            throw new IOException("Não achei a impressora da maquininha (InnerPrinter).");
        }
        conexao = s;
        saida = s.getOutputStream();
        return saida;
    }

    private void fechar() {
        try { if (saida != null) saida.close(); } catch (Exception ignorado) { }
        try { if (conexao != null) conexao.close(); } catch (Exception ignorado) { }
        saida = null;
        conexao = null;
    }

    /** Diagnóstico: Android, Bluetooth ligado, impressora interna pareada. */
    @SuppressLint("MissingPermission")
    @PluginMethod
    public void situacao(PluginCall call) {
        JSObject r = new JSObject();
        r.put("android", Build.VERSION.SDK_INT);
        r.put("modelo", Build.MODEL);
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        r.put("temBluetooth", ad != null);
        r.put("bluetoothLigado", ad != null && ad.isEnabled());
        boolean pareada = false;
        if (ad != null && !precisaPermissao()) {
            try {
                for (BluetoothDevice d : ad.getBondedDevices()) {
                    if (NOME_INTERNA.equals(d.getName()) || ENDERECO_INTERNA.equalsIgnoreCase(d.getAddress())) pareada = true;
                }
            } catch (Exception ignorado) { }
        }
        r.put("impressoraPareada", pareada);
        r.put("precisaPermissao", precisaPermissao());
        call.resolve(r);
    }

    @Override
    protected void handleOnDestroy() { fechar(); }
    /** segura o WebView até o Android terminar de ler a página (senão o coletor de lixo leva) */
    private WebView emImpressao;

    /** Bobina de 58 mm (2283 milésimos de polegada) de comprimento longo; o serviço corta no fim. */
    private static final PrintAttributes.MediaSize BOBINA_58 =
        new PrintAttributes.MediaSize("BOBINA_58", "Bobina 58 mm", 2283, 11690);

    @PluginMethod
    public void imprimir(final PluginCall call) {
        final String html = call.getString("html");
        final String titulo = call.getString("titulo", "Via do cliente");
        if (html == null || html.isEmpty()) { call.reject("Nada para imprimir."); return; }
        getActivity().runOnUiThread(() -> {
            try {
                final WebView w = new WebView(getActivity());
                emImpressao = w;
                w.getSettings().setJavaScriptEnabled(false);
                w.setWebViewClient(new WebViewClient() {
                    @Override public void onPageFinished(WebView view, String url) {
                        try {
                            PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(titulo);
                            PrintAttributes attrs = new PrintAttributes.Builder()
                                .setMediaSize(BOBINA_58)
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                .setColorMode(PrintAttributes.COLOR_MODE_MONOCHROME)
                                .build();
                            pm.print(titulo, adapter, attrs);
                            call.resolve();
                        } catch (Exception e) {
                            call.reject("A impressora não respondeu: " + e.getMessage());
                        }
                    }
                });
                w.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
            } catch (Exception e) {
                call.reject("A impressora não respondeu: " + e.getMessage());
            }
        });
    }

    /** Quais serviços de impressão o aparelho tem (pra saber se a Gertec instalou o dela). */
    @PluginMethod
    public void servicos(PluginCall call) {
        JSObject r = new JSObject();
        StringBuilder nomes = new StringBuilder();
        try {
            android.content.pm.PackageManager pmg = getContext().getPackageManager();
            java.util.List<android.content.pm.ResolveInfo> lista = pmg.queryIntentServices(
                new android.content.Intent("android.printservice.PrintService"), 0);
            for (android.content.pm.ResolveInfo ri : lista) {
                if (nomes.length() > 0) nomes.append(", ");
                nomes.append(ri.serviceInfo.packageName);
            }
        } catch (Exception ignorado) { }
        r.put("servicos", nomes.toString());
        call.resolve(r);
    }
}
