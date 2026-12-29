$ErrorActionPreference = "Stop"

$RootDir = Split-Path -Parent $PSScriptRoot
$InstallDir = Join-Path $RootDir ".local\livekit"
$ExePath = Join-Path $InstallDir "livekit-server.exe"
$DevVarsPath = Join-Path $RootDir "apps\worker\.dev.vars"

if (-not (Test-Path $InstallDir)) {
  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
}

if (-not (Test-Path $ExePath)) {
  Write-Host "Fetching latest open-source livekit/livekit Windows x64 release..." -ForegroundColor Cyan
  $Release = Invoke-RestMethod -Uri "https://api.github.com/repos/livekit/livekit/releases/latest" -Headers @{ "User-Agent" = "Collab-Local-Setup" }
  $Asset = $Release.assets | Where-Object { $_.name -match "windows_amd64\.zip$" } | Select-Object -First 1
  if (-not $Asset) {
    throw "Could not find windows_amd64.zip in latest livekit/livekit release."
  }
  $ZipPath = Join-Path $InstallDir "livekit.zip"
  Invoke-WebRequest -Uri $Asset.browser_download_url -OutFile $ZipPath
  Expand-Archive -Path $ZipPath -DestinationPath $InstallDir -Force
  Remove-Item $ZipPath -Force
  Write-Host "Installed livekit-server.exe ($($Release.tag_name))" -ForegroundColor Green
}

if (-not (Test-Path $DevVarsPath)) {
  @"
LIVEKIT_URL=ws://127.0.0.1:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=secret
"@ | Set-Content -Path $DevVarsPath -Encoding UTF8
  Write-Host "Configured apps/worker/.dev.vars for local LiveKit dev server." -ForegroundColor Green
} elseif (-not ((Get-Content $DevVarsPath -Raw) -match "LIVEKIT_URL=")) {
  Add-Content -Path $DevVarsPath -Value "`nLIVEKIT_URL=ws://127.0.0.1:7880`nLIVEKIT_API_KEY=devkey`nLIVEKIT_API_SECRET=secret"
  Write-Host "Appended LIVEKIT_* vars to apps/worker/.dev.vars." -ForegroundColor Green
}

Write-Host "Starting local Open-Source LiveKit SFU on ws://127.0.0.1:7880 ..." -ForegroundColor Cyan
& $ExePath --dev --bind 127.0.0.1
