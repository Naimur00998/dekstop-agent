# DesktopAgent build script. ASCII ONLY (Windows PowerShell 5.1 reads BOM-less files as ANSI).
#   powershell -ExecutionPolicy Bypass -File scripts\build-exe.ps1               -> dist\DesktopAgent\ (folder)
#   powershell -ExecutionPolicy Bypass -File scripts\build-exe.ps1 -SingleFile   -> + dist\DesktopAgent.exe (ONE file)
# Native-command output (Turbopack warnings, csc, npm) never kills this script: only exit codes decide.
param(
    [switch]$SingleFile,
    [switch]$SkipInstall
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step([string]$m) { Write-Host ''; Write-Host "==> $m" -ForegroundColor Cyan }
function Fail([string]$m) { Write-Host ''; Write-Host "BUILD FAILED: $m" -ForegroundColor Red; exit 1 }

# Run a native command with stderr tolerated; fail only on a non-zero exit code.
function Invoke-Native([string]$label, [scriptblock]$cmd) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $hadVar = Test-Path variable:PSNativeCommandErrorActionPreference
    if ($hadVar) { $prevN = $PSNativeCommandErrorActionPreference; $PSNativeCommandErrorActionPreference = $false }
    $global:LASTEXITCODE = 0
    try { & $cmd } finally {
        $ErrorActionPreference = $prev
        if ($hadVar) { $PSNativeCommandErrorActionPreference = $prevN }
    }
    $code = $global:LASTEXITCODE
    if ($code -ne 0) { Fail "$label failed (exit code $code)" }
}

function Test-AsciiFile([string]$path) {
    $bytes = [System.IO.File]::ReadAllBytes($path)
    foreach ($b in $bytes) { if ($b -gt 127) { return $false } }
    return $true
}

# ---------------------------------------------------------------- 1. running instance?
Step 'Checking for a running instance'
$running = Get-Process -Name 'DesktopAgent' -ErrorAction SilentlyContinue
$portBusy = $false
try {
    $tc = New-Object System.Net.Sockets.TcpClient
    $iar = $tc.BeginConnect('127.0.0.1', 7373, $null, $null)
    if ($iar.AsyncWaitHandle.WaitOne(500) -and $tc.Connected) { $portBusy = $true }
    $tc.Close()
}
catch { }
if ($running -or $portBusy) {
    Fail ("DesktopAgent is running (or port 7373 is in use). Stop it first: tray icon > Exit, or run:`n" +
        "    Get-Process DesktopAgent | Stop-Process -Force`n" +
        "then start this build again. (Never two builds at once.)")
}
Write-Host 'No running instance, port 7373 is free.'

# ---------------------------------------------------------------- 2. prerequisites
Step 'Checking prerequisites'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { Fail 'Node.js (22.13 or newer) was not found on PATH. Install it from https://nodejs.org and reopen PowerShell.' }
$nodeVer = (& node -v).Trim().TrimStart('v')
$parts = $nodeVer.Split('.')
if ([int]$parts[0] -lt 22 -or ([int]$parts[0] -eq 22 -and [int]$parts[1] -lt 13)) { Fail "Node $nodeVer is too old (the embedded SQLite needs 22.13+)." }
Write-Host "Node $nodeVer at $($nodeCmd.Source)"
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { Fail 'csc.exe (.NET Framework 4.x compiler) was not found under %WINDIR%\Microsoft.NET.' }
Write-Host "csc: $csc"

# ASCII guard on sources that PowerShell/csc read as ANSI
$asciiSources = @('agent\windows\agent.ps1', 'agent\launcher\Launcher.cs', 'agent\launcher\Stub.cs', 'agent\launcher\app.manifest', 'scripts\build-exe.ps1')
foreach ($f in $asciiSources) {
    $p = Join-Path $root $f
    if (-not (Test-Path $p)) { Fail "missing source file: $f" }
    if (-not (Test-AsciiFile $p)) { Fail "non-ASCII character in $f (it would break on Windows PowerShell 5.1 / csc)" }
}
Write-Host 'ASCII guard on sources: OK'

# ---------------------------------------------------------------- 3. npm install + build
if (-not $SkipInstall) {
    Step 'npm install (never npm ci)'
    Invoke-Native 'npm install' { npm install }
}
Step 'npm run build'
Invoke-Native 'npm run build' { npm run build }
if (-not (Test-Path (Join-Path $root '.next\standalone\server.js'))) { Fail '.next\standalone\server.js is missing - the Next.js standalone build did not produce output.' }

# ---------------------------------------------------------------- 4. WebView2 assemblies (no dotnet SDK needed)
Step 'WebView2 assemblies'
$wv = Join-Path $root 'vendor\webview2'
$wvFiles = @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')
function Test-WebView2Files { foreach ($n in $wvFiles) { if (-not (Test-Path (Join-Path $wv $n))) { return $false } }; return $true }
if (-not (Test-WebView2Files)) {
    New-Item -ItemType Directory -Force -Path $wv | Out-Null
    $nupkg = Get-ChildItem (Join-Path $root 'vendor') -Filter 'Microsoft.Web.WebView2*.nupkg' -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $nupkg) {
        $ver = '1.0.2592.51'
        $dest = Join-Path $root "vendor\Microsoft.Web.WebView2.$ver.nupkg"
        Write-Host "Downloading Microsoft.Web.WebView2 $ver from nuget.org (build time only; nothing is downloaded at launch)..."
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -UseBasicParsing -Uri "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$ver" -OutFile $dest
            $nupkg = Get-Item $dest
        }
        catch {
            Fail ("Could not download the WebView2 package ($($_.Exception.Message)).`n" +
                "Offline fix: download https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$ver on any PC, save it as`n" +
                "    $dest`n" +
                "(or copy Microsoft.Web.WebView2.Core.dll, Microsoft.Web.WebView2.WinForms.dll and the x64 WebView2Loader.dll into $wv) and run the build again.")
        }
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $map = @{
        'lib/net462/Microsoft.Web.WebView2.Core.dll'     = 'Microsoft.Web.WebView2.Core.dll'
        'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
        'runtimes/win-x64/native/WebView2Loader.dll'     = 'WebView2Loader.dll'
    }
    $zip = [System.IO.Compression.ZipFile]::OpenRead($nupkg.FullName)
    try {
        foreach ($e in $zip.Entries) {
            $key = $e.FullName.Replace('\', '/')
            if ($map.ContainsKey($key)) {
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, (Join-Path $wv $map[$key]), $true)
            }
        }
    }
    finally { $zip.Dispose() }
    if (-not (Test-WebView2Files)) { Fail "The WebView2 package did not contain the expected files. Put the three DLLs into $wv manually." }
}
Write-Host "WebView2 assemblies present in $wv"

# ---------------------------------------------------------------- 5. stage dist\DesktopAgent
Step 'Staging dist\DesktopAgent'
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist 'DesktopAgent'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force -Path $stage | Out-Null
$appDir = Join-Path $stage 'app'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $root '.next\standalone\*') $appDir
New-Item -ItemType Directory -Force -Path (Join-Path $appDir '.next') | Out-Null
Copy-Item -Recurse -Force (Join-Path $root '.next\static') (Join-Path $appDir '.next\static')
if (Test-Path (Join-Path $root 'public')) { Copy-Item -Recurse -Force (Join-Path $root 'public') (Join-Path $appDir 'public') }
# anything that must never be in the package, even if tracing pulled it in
foreach ($n in @('dist', 'data', 'agent', 'scripts', 'vendor', '.env', '.env.local', '.env.production', '.env.development')) {
    $p = Join-Path $appDir $n
    if (Test-Path $p) { Remove-Item -Recurse -Force $p }
}
# no TypeScript source in the package (compiled output only; dependency typings are not needed at runtime)
Get-ChildItem $appDir -Recurse -Include '*.ts', '*.tsx' -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\node_modules\\' } | Remove-Item -Force -ErrorAction SilentlyContinue

New-Item -ItemType Directory -Force -Path (Join-Path $stage 'node') | Out-Null
Copy-Item -Force $nodeCmd.Source (Join-Path $stage 'node\node.exe')
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'agent\windows') | Out-Null
Copy-Item -Force (Join-Path $root 'agent\windows\agent.ps1') (Join-Path $stage 'agent\windows\agent.ps1')
New-Item -ItemType Directory -Force -Path (Join-Path $stage 'scripts\lib') | Out-Null
foreach ($s in @('set-console-password.mjs', 'smoke-check.mjs', 'direct-check.mjs', 'approval-check.mjs')) {
    Copy-Item -Force (Join-Path $root "scripts\$s") (Join-Path $stage "scripts\$s")
}
Copy-Item -Force (Join-Path $root 'scripts\lib\check-lib.mjs') (Join-Path $stage 'scripts\lib\check-lib.mjs')
foreach ($d in @('README.md', 'USAGE.md', 'CHANGELOG.md', 'DEVIATIONS.md')) {
    if (Test-Path (Join-Path $root $d)) { Copy-Item -Force (Join-Path $root $d) (Join-Path $stage $d) }
}

# ---------------------------------------------------------------- 6. compile the launcher
Step 'Compiling DesktopAgent.exe (C# launcher + WebView2)'
$exe = Join-Path $stage 'DesktopAgent.exe'
$core = Join-Path $wv 'Microsoft.Web.WebView2.Core.dll'
$wf = Join-Path $wv 'Microsoft.Web.WebView2.WinForms.dll'
$cscArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
    ('/out:' + $exe),
    ('/win32manifest:' + (Join-Path $root 'agent\launcher\app.manifest')),
    ('/reference:' + $core), ('/reference:' + $wf),
    '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll',
    (Join-Path $root 'agent\launcher\Launcher.cs')
)
Invoke-Native 'csc (launcher)' { & $csc @cscArgs }
foreach ($n in $wvFiles) { Copy-Item -Force (Join-Path $wv $n) (Join-Path $stage $n) }

# assert the required files beside the exe before claiming anything
foreach ($n in (@('DesktopAgent.exe') + $wvFiles + @('node\node.exe', 'app\server.js', 'agent\windows\agent.ps1'))) {
    if (-not (Test-Path (Join-Path $stage $n))) { Fail "staged package is missing $n" }
}
Write-Host 'Launcher compiled; WebView2 Core/WinForms/Loader (x64) are beside the exe.'

# ---------------------------------------------------------------- 7. hygiene + ASCII guard on the PAYLOAD
function Test-Hygiene([string]$dir) {
    $forbidden = @('agent.token', 'console.credentials', 'openrouter.key', 'mcp.token', 'master.key', 'secrets.json', 'agent.db', '.env', '.env.local')
    $bad = @()
    foreach ($f in (Get-ChildItem $dir -Recurse -Force -File -ErrorAction SilentlyContinue)) {
        if ($forbidden -contains $f.Name.ToLowerInvariant()) { $bad += $f.FullName }
        elseif ($f.FullName -notmatch '\\node_modules\\' -and $f.Extension -match '^\.(key|pem|pfx|credentials|token)$') { $bad += $f.FullName }
    }
    foreach ($d in @('data', 'app\data')) {
        if (Test-Path (Join-Path $dir $d)) { $bad += (Join-Path $dir $d) }
    }
    return $bad
}
Step 'Hygiene check on the package'
$bad = Test-Hygiene $stage
if ($bad.Count -gt 0) { Fail ("hygiene: forbidden credential/data files in the package:`n  " + ($bad -join "`n  ")) }
foreach ($f in @('agent\windows\agent.ps1')) {
    if (-not (Test-AsciiFile (Join-Path $stage $f))) { Fail "payload ASCII guard: non-ASCII in $f" }
}
Write-Host 'HYGIENE OK: no agent.token, console.credentials, openrouter.key, mcp.token, master.key, secrets.json, agent.db, .env, key/pem files, or data folder in the package (verified by scan, not just deletion).'

# ---------------------------------------------------------------- 8. optional single file
$singleOut = $null
if ($SingleFile) {
    Step 'Packing the single-file DesktopAgent.exe'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $payloadZip = Join-Path $dist 'payload.zip'
    $payloadId = Join-Path $dist 'payload.id'
    if (Test-Path $payloadZip) { Remove-Item -Force $payloadZip }
    [System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    [System.IO.File]::WriteAllText($payloadId, [Guid]::NewGuid().ToString('N'))
    $singleOut = Join-Path $dist 'DesktopAgent.exe'
    if (Test-Path $singleOut) { Remove-Item -Force $singleOut }
    $stubArgs = @(
        '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
        ('/out:' + $singleOut),
        ('/win32manifest:' + (Join-Path $root 'agent\launcher\app.manifest')),
        ('/resource:' + $payloadZip + ',payload.zip'),
        ('/resource:' + $payloadId + ',payload.id'),
        '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll', '/reference:System.IO.Compression.dll',
        (Join-Path $root 'agent\launcher\Stub.cs')
    )
    Invoke-Native 'csc (single-file stub)' { & $csc @stubArgs }
    Remove-Item -Force $payloadZip, $payloadId
    if (-not (Test-Path $singleOut)) { Fail 'the single-file exe was not produced' }
}

# ---------------------------------------------------------------- 9. summary
Write-Host ''
Write-Host 'DONE' -ForegroundColor Green
Write-Host ("  Folder build : {0}  (double-click DesktopAgent.exe)" -f $stage)
if ($singleOut) { Write-Host ("  Single file  : {0}  ({1:N1} MB) - copy ONLY this file anywhere and double-click it" -f $singleOut, ((Get-Item $singleOut).Length / 1MB)) }
Write-Host '  First time   : node scripts\set-console-password.mjs   (sets your console login; hash only)'
Write-Host '  Defender     : if SmartScreen/Defender prompts, exclude the folder you run it from (see README).'
exit 0
