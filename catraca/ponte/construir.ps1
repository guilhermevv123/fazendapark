# Monta o programa da portaria (PonteCatraca.exe) em 32 bits — a EasyInner.dll da Topdata só roda assim.
# Uso: powershell -ExecutionPolicy Bypass -File construir.ps1      → sai em dist\PonteCatraca\
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
uv python install cpython-3.12-windows-x86
if (-not (Test-Path .venv32)) { uv venv .venv32 --python cpython-3.12-windows-x86 }
uv pip install --python .venv32\Scripts\python.exe pyinstaller
& .venv32\Scripts\python.exe -c "import struct,sys; assert struct.calcsize('P')==4, 'Python nao e 32 bits'; print('python 32 bits ok')"
& .venv32\Scripts\pyinstaller.exe --noconfirm --clean --noconsole --onedir --name PonteCatraca ponte.pyw
Copy-Item config.exemplo.json, instalar.ps1, LEIA-ME.md dist\PonteCatraca\ -Force
if (Test-Path EasyInner.dll) { Copy-Item EasyInner.dll dist\PonteCatraca\ -Force }
else { Write-Host "ATENCAO: falta a EasyInner.dll (vem no kit da Topdata). Copie para dist\PonteCatraca antes de levar." -ForegroundColor Yellow }
Write-Host "Pronto: dist\PonteCatraca\PonteCatraca.exe"
