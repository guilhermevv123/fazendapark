package br.com.conquistapark.comandas;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Atualiza o próprio APK pelo Wi-Fi (APK 1.21, pedido do dono em 20/12/2026: "as próximas
 * atualizações têm que funcionar sem precisar subir um APK novo, via Wi-Fi").
 *
 * As telas já se atualizam sozinhas (capgo, ver atualizacao.ts). Isto cobre a parte nativa: a
 * página manda o endereço do APK novo, a maquininha baixa pelo Wi-Fi, confere que é o MESMO app
 * (mesmo pacote) e versão maior, e abre o instalador do Android. O Android exige um toque em
 * "Instalar" (sem isso só com o aparelho em modo "proprietário do dispositivo", que pede reset de
 * fábrica). A assinatura é conferida pelo próprio Android: APK com outra chave não instala por cima.
 */
@CapacitorPlugin(name = "Atualizador")
public class AtualizadorPlugin extends Plugin {
    private static final Object TRAVA = new Object();

    private long versaoInstalada() {
        try {
            PackageInfo p = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
        } catch (Exception e) { return 0; }
    }

    @PluginMethod
    public void instalar(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) { call.reject("Endereço do app novo inválido."); return; }
        // Android 8+: a permissão "instalar apps desconhecidos" é por app; no 7 vale a chave geral
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception ignorado) { }
            call.reject("Ligue \"Permitir desta fonte\" para o app Comandas e toque em Atualizar de novo.");
            return;
        }
        new Thread(() -> {
            synchronized (TRAVA) {
                File pasta = new File(getContext().getCacheDir(), "atualizacao");
                File apk = new File(pasta, "comandas.apk");
                try {
                    if (!pasta.exists() && !pasta.mkdirs()) throw new IOException("sem espaço para baixar");
                    if (apk.exists()) apk.delete();
                    baixar(url, apk, 0);
                    PackageManager pm = getContext().getPackageManager();
                    PackageInfo novo = pm.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
                    if (novo == null) throw new IOException("o arquivo baixado não é um app válido");
                    if (!getContext().getPackageName().equals(novo.packageName)) throw new IOException("o arquivo baixado é de outro app");
                    long versaoNova = Build.VERSION.SDK_INT >= 28 ? novo.getLongVersionCode() : novo.versionCode;
                    if (versaoNova <= versaoInstalada()) throw new IOException("esta maquininha já está com o app mais novo");
                    Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                    Intent i = new Intent(Intent.ACTION_INSTALL_PACKAGE);
                    i.setDataAndType(uri, "application/vnd.android.package-archive");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    i.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, false);
                    getContext().startActivity(i);
                    JSObject r = new JSObject();
                    r.put("versao", novo.versionName);
                    call.resolve(r);
                } catch (Exception e) {
                    call.reject("Não deu para atualizar: " + (e.getMessage() == null ? "sem internet" : e.getMessage()));
                }
            }
        }).start();
    }

    /** baixa seguindo os redirecionamentos (o link do GitHub redireciona; só https) */
    private void baixar(String endereco, File destino, int saltos) throws IOException {
        if (saltos > 5) throw new IOException("redirecionamentos demais");
        HttpURLConnection c = (HttpURLConnection) new URL(endereco).openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        try {
            int st = c.getResponseCode();
            if (st >= 300 && st < 400) {
                String prox = c.getHeaderField("Location");
                if (prox == null) throw new IOException("redirecionamento sem destino");
                String abs = new URL(new URL(endereco), prox).toString();
                if (!abs.startsWith("https://")) throw new IOException("endereço inseguro");
                baixar(abs, destino, saltos + 1);
                return;
            }
            if (st != 200) throw new IOException("servidor respondeu " + st);
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(destino)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
        } finally {
            c.disconnect();
        }
    }
}
