$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$backendDir = Join-Path $root 'backend'
$frontendDir = Join-Path $root 'frontend'
$configPath = Join-Path $frontendDir 'public\config.js'
$examplePath = Join-Path $frontendDir 'public\config.example.js'
$logDir = Join-Path $root '.tmp-dev'
$backendLog = Join-Path $logDir 'backend.log'
$backendErr = Join-Path $logDir 'backend.err.log'
$frontendLog = Join-Path $logDir 'frontend.log'
$frontendErr = Join-Path $logDir 'frontend.err.log'
$backendPort = 3480
$frontendPort = 5173

$started = New-Object System.Collections.ArrayList

function Write-Step([string]$text) {
  Write-Host "==> $text" -ForegroundColor Cyan
}

function Write-Warn([string]$text) {
  Write-Host "    $text" -ForegroundColor Yellow
}

function Fail([string]$text) {
  Write-Host "!!  $text" -ForegroundColor Red
  exit 1
}

function Test-PortInUse([int]$port) {
  $client = New-Object System.Net.Sockets.TcpClient
  try {
    $client.Connect('127.0.0.1', $port)
    return $true
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

function Test-Http([string]$url) {
  try {
    $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
    return $response.StatusCode -ge 200 -and $response.StatusCode -lt 500
  } catch {
    return $false
  }
}

function Stop-Started {
  foreach ($process in $started) {
    if ($process -and -not $process.HasExited) {
      Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    }
  }
}

function Show-LogTail([string]$path) {
  if (Test-Path $path) {
    Write-Host "---- $path" -ForegroundColor DarkGray
    Get-Content $path -Tail 15 | ForEach-Object { Write-Host "    $_" -ForegroundColor DarkGray }
  }
}

try {
  Write-Step '检查 Node.js'
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Fail '未找到 node，请先安装 Node.js 20 或更高版本。'
  }
  Write-Host "    Node $(node --version)"

  Write-Step '检查前端配置'
  if (-not (Test-Path $configPath)) {
    Copy-Item -LiteralPath $examplePath -Destination $configPath
    Fail "已生成 frontend\public\config.js。请把 local.token 改成 WATCH_TOKEN，再双击本脚本。"
  }

  $tokenScript = @'
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(process.argv[1], 'utf8'), ctx);
const local = (ctx.window.WATCH_CONFIG || {}).local || {};
process.stdout.write(typeof local.token === 'string' ? local.token : '');
'@
  $token = (& node -e $tokenScript $configPath | Out-String).Trim()
  if (-not $token -or $token -like '*replace-with*') {
    Fail "frontend\public\config.js 里的 local.token 还没填。填入与 WATCH_TOKEN 相同的令牌后再运行。"
  }

  New-Item -ItemType Directory -Force -Path $logDir | Out-Null

  Write-Step "启动伴生程序（$backendPort）"
  if (Test-PortInUse $backendPort) {
    Write-Warn "端口 $backendPort 已在监听，复用现有进程。"
  } else {
    $env:WATCH_TOKEN = $token
    if (-not $env:MAGPIE_URL) { $env:MAGPIE_URL = 'http://127.0.0.1:3425' }
    $backend = Start-Process -FilePath 'node.exe' -ArgumentList 'src/index.js' `
      -WorkingDirectory $backendDir -NoNewWindow -PassThru `
      -RedirectStandardOutput $backendLog -RedirectStandardError $backendErr
    [void]$started.Add($backend)
    Write-Host "    已启动，Magpie 地址 $env:MAGPIE_URL"
  }

  Write-Step "启动前端开发服务器（$frontendPort）"
  if (Test-PortInUse $frontendPort) {
    Write-Warn "端口 $frontendPort 已在监听，复用现有进程。"
  } else {
    $vite = Join-Path $frontendDir 'node_modules\vite\bin\vite.js'
    if (-not (Test-Path $vite)) {
      Write-Warn '前端依赖缺失，先运行 npm install…'
      Push-Location $frontendDir
      try {
        & npm.cmd install
        if ($LASTEXITCODE -ne 0) { Fail 'npm install 失败。' }
      } finally {
        Pop-Location
      }
    }
    $frontend = Start-Process -FilePath 'node.exe' -ArgumentList "`"$vite`"" `
      -WorkingDirectory $frontendDir -NoNewWindow -PassThru `
      -RedirectStandardOutput $frontendLog -RedirectStandardError $frontendErr
    [void]$started.Add($frontend)
  }

  Write-Step '等待服务就绪'
  $deadline = (Get-Date).AddSeconds(45)
  $backendOk = $false
  $frontendOk = $false
  while ((Get-Date) -lt $deadline) {
    if (-not $backendOk) { $backendOk = Test-Http "http://127.0.0.1:$backendPort/healthz" }
    if (-not $frontendOk) { $frontendOk = Test-Http "http://127.0.0.1:$frontendPort/" }
    if ($backendOk -and $frontendOk) { break }
    Start-Sleep -Milliseconds 500
  }

  if (-not $backendOk) {
    Show-LogTail $backendErr
    Show-LogTail $backendLog
    Fail "伴生程序没有在 $backendPort 上就绪。"
  }
  if (-not $frontendOk) {
    Show-LogTail $frontendErr
    Show-LogTail $frontendLog
    Fail "前端没有在 $frontendPort 上就绪。"
  }

  if (-not (Test-PortInUse 3425)) {
    Write-Warn '本机 3425 上没有 Magpie。看板会先显示断线，Magpie 启动后自动重连。'
  }

  Write-Step '打开浏览器'
  Start-Process "http://127.0.0.1:$frontendPort/"

  Write-Host ''
  Write-Host '前后端已启动：' -ForegroundColor Green
  Write-Host "  看板      http://127.0.0.1:$frontendPort/"
  Write-Host "  伴生程序  http://127.0.0.1:$backendPort/healthz"
  Write-Host "  日志      $logDir"
  Write-Host ''
  Write-Host '关闭这个窗口即可停止本次启动的前后端。' -ForegroundColor DarkGray

  while ($true) {
    Start-Sleep -Seconds 1
  }
} finally {
  Stop-Started
}
