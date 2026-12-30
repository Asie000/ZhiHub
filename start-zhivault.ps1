param(
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$DataDir = Join-Path $BackendDir "data"
$HealthUrl = "http://127.0.0.1:8765/api/health"
$AppUrl = "http://127.0.0.1:8765"
$PidFile = Join-Path $DataDir "zhivault.pid"
$StdoutLog = Join-Path $DataDir "server.out.log"
$StderrLog = Join-Path $DataDir "server.err.log"

function Write-Step {
    param([string]$Message)
    Write-Host "[ZhiVault] $Message"
}

function Test-ZhiVaultRunning {
    try {
        $Health = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 2
        return $Health.status -eq "ok"
    }
    catch {
        return $false
    }
}

function Open-ZhiVault {
    if (-not $NoBrowser) {
        Start-Process $AppUrl
    }
}

$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
if (Test-Path -LiteralPath $VenvPython) {
    $PythonPath = $VenvPython
}
elseif (Get-Command python -ErrorAction SilentlyContinue) {
    }
else {
    throw "未找到 Python。请先安装 Python 3.11 或更高版本，或创建 backend\.venv。"
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "未找到 Node.js/npm。请先安装 Node.js 20 或更高版本。"
}

Set-Location $Root
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

if (Test-ZhiVaultRunning) {
    Write-Step "本地服务已经运行，直接打开管理台。"
    Open-ZhiVault
    exit 0
}

Write-Step "检查后端依赖..."
& $PythonPath -c "import fastapi, uvicorn, sqlalchemy, aiosqlite, httpx, bs4, markdownify, openai, pydantic" 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Step "安装后端依赖..."
    & $PythonPath -m pip install -r (Join-Path $BackendDir "requirements.txt")
    if ($LASTEXITCODE -ne 0) {
        throw "后端依赖安装失败，请检查网络和 Python 环境。"
    }
}

$FrontendNodeModules = Join-Path $FrontendDir "node_modules"
if (-not (Test-Path -LiteralPath $FrontendNodeModules)) {
    Write-Step "安装管理台依赖..."
    & npm --prefix $FrontendDir install
    if ($LASTEXITCODE -ne 0) {
        throw "管理台依赖安装失败，请检查网络和 Node.js 环境。"
    }
}

$DistIndex = Join-Path $FrontendDir "dist\index.html"
$NeedsBuild = -not (Test-Path -LiteralPath $DistIndex)
if (-not $NeedsBuild) {
    $SourcePaths = @(
        (Join-Path $FrontendDir "src"),
        (Join-Path $FrontendDir "index.html"),
        (Join-Path $FrontendDir "package.json"),
        (Join-Path $FrontendDir "vite.config.ts"),
        (Join-Path $FrontendDir "tailwind.config.js")
    )
    $NewestSource = $SourcePaths |
        Where-Object { Test-Path -LiteralPath $_ } |
        ForEach-Object {
            $Item = Get-Item -LiteralPath $_
            if ($Item.PSIsContainer) {
                Get-ChildItem -LiteralPath $_ -Recurse -File
            }
            else {
                $Item
            }
        } |
        Sort-Object LastWriteTimeUtc -Descending |
        Select-Object -First 1
    if ($NewestSource -and $NewestSource.LastWriteTimeUtc -gt (Get-Item -LiteralPath $DistIndex).LastWriteTimeUtc) {
        $NeedsBuild = $true
    }
}

if ($NeedsBuild) {
    Write-Step "构建管理台..."
    & npm --prefix $FrontendDir run build
    if ($LASTEXITCODE -ne 0) {
        throw "管理台构建失败。"
    }
}

Write-Step "在后台启动本地服务..."
$PythonPath = (Get-Command python).Source
$Arguments = @(
    "-m",
    "uvicorn",
    "app.main:app",
    "--app-dir",
    "`"$BackendDir`"",
    "--host",
    "127.0.0.1",
    "--port",
    "8765"
)

$Process = Start-Process `
    -FilePath $PythonPath `
    -ArgumentList $Arguments `
    -WorkingDirectory $Root `
    -WindowStyle Hidden `
    -RedirectStandardOutput $StdoutLog `
    -RedirectStandardError $StderrLog `
    -PassThru

Set-Content -LiteralPath $PidFile -Value $Process.Id -Encoding ASCII

$Ready = $false
for ($Attempt = 1; $Attempt -le 40; $Attempt += 1) {
    if (Test-ZhiVaultRunning) {
        $Ready = $true
        break
    }
    if ($Process.HasExited) {
        break
    }
    Start-Sleep -Milliseconds 500
}

if (-not $Ready) {
    $ErrorTail = ""
    if (Test-Path -LiteralPath $StderrLog) {
        $ErrorTail = (Get-Content -LiteralPath $StderrLog -Tail 12 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
    }
    if (-not $Process.HasExited) {
        Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
    if ($ErrorTail) {
        throw "本地服务启动失败：$([Environment]::NewLine)$ErrorTail"
    }
    throw "本地服务启动超时，请查看 $StderrLog"
}

Write-Step "启动成功：$AppUrl"
Write-Step "Chrome 扩展目录：$(Join-Path $Root 'extension')"
Write-Step "服务 PID：$($Process.Id)，关闭电脑或从任务管理器结束该进程即可停止。"
Open-ZhiVault
