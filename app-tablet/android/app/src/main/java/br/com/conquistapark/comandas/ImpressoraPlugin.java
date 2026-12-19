package br.com.conquistapark.comandas;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Impressora da maquininha (APK 1.19, 19/12/2026, pedido do dono): imprime a via de consumo do
 * cliente pelo serviço de impressão do próprio Android (o da Gertec, quando a TSG810 tem). Sem o
 * SDK da Gertec: a página manda o HTML da via, ele é desenhado num WebView fora da tela e vai pro
 * PrintManager, com a bobina de 58 mm como tamanho. Se o aparelho não tiver serviço de impressão,
 * o Android mostra só "Salvar como PDF" — é assim que se descobre.
 */
@CapacitorPlugin(name = "Impressora")
public class ImpressoraPlugin extends Plugin {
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
