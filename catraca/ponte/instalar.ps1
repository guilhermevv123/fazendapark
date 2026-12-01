# Roda UMA vez no computador da portaria, como administrador, de dentro da pasta PonteCatraca.
#   - copia para C:\PonteCatraca
#   - abre a porta 3570 no firewall (as catracas se conectam neste computador)
#   - cria atalho na área de trabalho e para abrir sozinho com o Windows
$ErrorActionPreference = "Stop"
$destino = "C:\PonteCatraca"
New-Item -ItemType Directory -Force $destino | Out-Null
Copy-Item "$PSScriptRoot\*" $destino -Recurse -Force
if (-not (Test-Path "$destino\config.json")) { Copy-Item "$destino\config.exemplo.json" "$destino\config.json" }
$porta = (Get-Content "$destino\config.json" -Raw | ConvertFrom-Json).porta
if (-not $porta) { $porta = 3570 }
if (-not (Get-NetFirewallRule -DisplayName "Ponte Conquista Park" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName "Ponte Conquista Park" -Direction Inbound -Protocol TCP -LocalPort $porta -Action Allow | Out-Null
}
$w = New-Object -ComObject WScript.Shell
foreach ($lnk in @("$([Environment]::GetFolderPath('Desktop'))\Ponte Conquista Park.lnk",
                   "$([Environment]::GetFolderPath('Startup'))\Ponte Conquista Park.lnk")) {
  $s = $w.CreateShortcut($lnk); $s.TargetPath = "$destino\PonteCatraca.exe"; $s.WorkingDirectory = $destino; $s.Save()
}
# o computador não pode dormir no meio do evento
powercfg /change standby-timeout-ac 0
powercfg /change monitor-timeout-ac 0
Write-Host "Instalado em $destino. Edite config.json (endereço do sistema, PIN do gerente, Inner de cada catraca) e abra pelo atalho."
