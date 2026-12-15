import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'br.com.conquistapark.comandas',
  appName: 'Conquista Park',
  webDir: 'dist',
  // inspeção pelo cabo/ADB (chrome://inspect): só quem já tem a depuração do aparelho entra
  android: { allowMixedContent: false, webContentsDebuggingEnabled: true },
  plugins: {
    // as chamadas pro sistema saem pelo Android (não pelo navegador do app): sem CORS e sem
    // cabeçalho Origin, que o porteiro de /api/comandas aceita (`mutacaoDeOutroSite`)
    CapacitorHttp: { enabled: true },
    // o login é a sessão do sistema (cookie): guardada no Android, vale nas próximas chamadas
    CapacitorCookies: { enabled: true },
  },
}

export default config
