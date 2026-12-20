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
                java.util.List<String> erros = new java.util.ArrayList<>();
                // 1) a conexão que ficou aberta da via anterior
                if (saida != null && conexao != null && conexao.isConnected()) {
                    try { escrever(saida, dados); call.resolve(); return; }
                    catch (Exception e) { erros.add("conexão anterior: " + motivo(e)); fechar(); }
                }
                // 2) conexão nova: o jeito que funcionou da última vez primeiro, depois os outros
                BluetoothDevice disp;
                try { disp = impressora(); } catch (Exception e) { call.reject(motivo(e)); return; }
                java.util.List<Integer> ordem = new java.util.ArrayList<>();
                if (jeitoQueFunciona >= 0) ordem.add(jeitoQueFunciona);
                for (int j = 0; j < JEITOS.length; j++) if (j != jeitoQueFunciona) ordem.add(j);
                for (int j : ordem) {
                    try {
                        BluetoothSocket s = abrir(disp, j);
                        conexao = s;
                        saida = s.getOutputStream();
                        esperarPronta(s);
                        escrever(saida, dados);
                        jeitoQueFunciona = j;
                        call.resolve();
                        return;
                    } catch (Exception e) {
                        erros.add(JEITOS[j] + ": " + motivo(e));
                        fechar();
                    }
                }
                String pareada = "?";
                try { pareada = disp.getBondState() == BluetoothDevice.BOND_BONDED ? "sim" : "não"; } catch (Exception ignorado) { }
                call.reject("A impressora não respondeu (pareada: " + pareada + "). " + android.text.TextUtils.join(" | ", erros));
            }
        }).start();
    }

    /** jeitos de abrir a conexão com a InnerPrinter, na ordem em que são tentados */
    private static final String[] JEITOS = { "UUID Gertec", "UUID SPP", "UUID Gertec sem pareamento", "canal 1" };
    private static final UUID UUID_SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    /** o jeito que deu certo (vale enquanto o app estiver aberto) */
    private static int jeitoQueFunciona = -1;

    private static String motivo(Exception e) {
        String m = e.getMessage();
        if (e instanceof NullPointerException) return "impressora ainda não estava pronta";
        return m == null || m.isEmpty() ? e.getClass().getSimpleName() : m;
    }

    @SuppressLint("MissingPermission")
    private BluetoothSocket abrir(BluetoothDevice disp, int jeito) throws Exception {
        BluetoothSocket s;
        if (jeito == 0) s = disp.createRfcommSocketToServiceRecord(UUID_INTERNA);
        else if (jeito == 1) s = disp.createRfcommSocketToServiceRecord(UUID_SPP);
        else if (jeito == 2) s = disp.createInsecureRfcommSocketToServiceRecord(UUID_INTERNA);
        else s = (BluetoothSocket) disp.getClass().getMethod("createRfcommSocket", int.class).invoke(disp, 1);
        try { s.connect(); } catch (IOException e) {
            try { s.close(); } catch (Exception ignorado) { }
            throw new IOException("não conectou (" + motivo(e) + ")");
        }
        return s;
    }

    /**
     * Na TSG810 a impressora é virtual: o connect() volta antes de o canal de escrita existir
     * (20/12/2026: "write ... on a null object reference" na 1ª via). Espera o canal aparecer.
     */
    private static void esperarPronta(BluetoothSocket s) throws InterruptedException {
        java.lang.reflect.Field f;
        try { f = BluetoothSocket.class.getDeclaredField("mSocketOS"); f.setAccessible(true); }
        catch (Throwable t) { Thread.sleep(500); return; }
        for (int i = 0; i < 30; i++) {
            try { if (f.get(s) != null) return; } catch (Throwable t) { Thread.sleep(500); return; }
            Thread.sleep(100);
        }
    }

    /** Escreve a via em pedaços. O 1º pedaço insiste por até 3 s se o canal ainda não estiver pronto. */
    private static void escrever(OutputStream out, byte[] dados) throws Exception {
        for (int i = 0; i < dados.length; i += 512) {
            int n = Math.min(512, dados.length - i);
            for (int t = 0; ; t++) {
                try { out.write(dados, i, n); break; }
                catch (NullPointerException e) { if (i > 0 || t >= 15) throw e; Thread.sleep(200); }
            }
            out.flush();
            Thread.sleep(4);
        }
    }

    @SuppressLint("MissingPermission")
    private BluetoothDevice impressora() throws Exception {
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
        if (disp == null) {
            // não pareada ainda: o manual da Gertec pareia a InnerPrinter antes de conectar
            disp = ad.getRemoteDevice(ENDERECO_INTERNA);
            try {
                if (disp.getBondState() != BluetoothDevice.BOND_BONDED) {
                    disp.createBond();
                    for (int i = 0; i < 25 && disp.getBondState() != BluetoothDevice.BOND_BONDED; i++) Thread.sleep(200);
                }
            } catch (Exception ignorado) { }
        }
        try { ad.cancelDiscovery(); } catch (Exception ignorado) { }
        return disp;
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
