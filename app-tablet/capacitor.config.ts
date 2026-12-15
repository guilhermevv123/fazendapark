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
    // atualização sozinha das telas (src/atualizacao.ts): modo manual, pacote vindo do NOSSO site.
    // statsUrl/channelUrl vazios: nada vai pro servidor da Capgo. resetWhenUpdate: APK novo
    // instalado volta pras telas que vêm dentro dele. Sem "estou de pé" em 15 s → volta sozinho.
    CapacitorUpdater: {
      autoUpdate: false,
      statsUrl: '',
      channelUrl: '',
      appReadyTimeout: 15000,
      resetWhenUpdate: true,
      autoDeleteFailed: true,
      autoDeletePrevious: true,
    },
  },
}

export default config
