param(
    [string]$Avd = 'Letec_Pixel_9_Android17',
    [switch]$Legacy # l'ancienne application au lieu de la nouvelle
)

$ErrorActionPreference = 'Stop'
$sdk = $env:ANDROID_HOME
if (!$sdk) { $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$emulator = Join-Path $sdk 'emulator\emulator.exe'
$adb = Join-Path $sdk 'platform-tools\adb.exe'
if (!(Test-Path -LiteralPath $emulator) -or !(Test-Path -LiteralPath $adb)) {
    throw 'Android SDK introuvable. Définissez ANDROID_HOME.'
}
if ($Avd -notmatch '^[\w.-]+$' -or !((& $emulator -list-avds) -contains $Avd)) {
    throw "Appareil virtuel introuvable : $Avd"
}

$projectDir = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'AppIdentity.ps1')
$app = Get-AppIdentity $Legacy.IsPresent
# La version la plus haute parmi les <nom>-X.Y.Z.apk du dossier (les variantes comme -test sont ignorées).
$apkName = '^' + [regex]::Escape($app.FilePrefix) + '-(\d+\.\d+\.\d+)\.apk$'
$apkPath = Get-ChildItem -LiteralPath $projectDir -Filter '*.apk' |
    Where-Object { $_.Name -match $apkName } |
    Sort-Object { [version]($_.Name -replace $apkName, '$1') } -Descending |
    Select-Object -First 1 -ExpandProperty FullName
if (!$apkPath) {
    $apkPath = Join-Path $projectDir "app\build\outputs\apk\$($app.Flavor)\debug\app-$($app.Flavor)-debug.apk"
}
if (!(Test-Path -LiteralPath $apkPath -PathType Leaf)) {
    throw "APK introuvable. Placez $($app.FilePrefix)-X.Y.Z.apk dans le dossier du projet ou compilez avec gradlew.bat assemble$($app.Task)Debug."
}

function Open-Letec([string]$Serial) {
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
        if ((& $adb -s $Serial shell getprop sys.boot_completed) -eq '1') { break }
        Start-Sleep -Seconds 2
    }
    if ($attempt -eq 90) { throw "Android ne termine pas son démarrage." }
    $installedHash = ''
    $installed = & $adb -s $Serial shell pm path $app.Package
    foreach ($entry in $installed) {
        if ($entry -match '^package:([/A-Za-z0-9._+=~-]+/base\.apk)$') {
            $remoteApk = $Matches[1]
            $hashLine = & $adb -s $Serial shell sha256sum $remoteApk
            if ($hashLine -match '^([a-fA-F0-9]{64})') { $installedHash = $Matches[1] }
            break
        }
    }
    $hashAlgorithm = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($apkPath)
    try {
        $localHash = [BitConverter]::ToString($hashAlgorithm.ComputeHash($stream)).Replace('-', '')
    } finally {
        $stream.Dispose()
        $hashAlgorithm.Dispose()
    }
    if ($installedHash -ne $localHash) {
        & $adb -s $Serial install -r $apkPath
        if ($LASTEXITCODE) { throw "Android a refusé l'installation de $($app.Name)." }
    }
    & $adb -s $Serial shell am start -W -n "$($app.Package)/be.letecplus.MainActivity"
    if ($LASTEXITCODE) { throw "Impossible de lancer $($app.Name) sur $Serial." }
    Write-Host "$($app.Name) est ouvert sur $Avd ($Serial)."
}

function Get-AvdName([string]$Serial) {
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = $adb
    $start.Arguments = "-s $Serial shell getprop ro.boot.qemu.avd_name"
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $probe = [Diagnostics.Process]::Start($start)
    try {
        if (!$probe.WaitForExit(3000)) {
            $probe.Kill()
            return ''
        }
        return $probe.StandardOutput.ReadToEnd().Trim()
    } finally {
        $probe.Dispose()
    }
}

function Test-PortPair([int]$Port) {
    $listeners = @()
    try {
        foreach ($candidate in @($Port, ($Port + 1))) {
            $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $candidate)
            $listeners += $listener
            $listener.ExclusiveAddressUse = $true
            $listener.Start()
        }
        return $true
    } catch [Net.Sockets.SocketException] {
        return $false
    } finally {
        foreach ($listener in $listeners) { $listener.Stop() }
    }
}

$startupLock = [Threading.Mutex]::new($false, 'Local\LetecAndroidEmulatorLauncher')
if (!$startupLock.WaitOne(0)) {
    $startupLock.Dispose()
    return
}
try {
    & $adb start-server
    if ($LASTEXITCODE) { throw "Le serveur ADB n’a pas démarré." }
    foreach ($row in (& $adb devices)) {
        if ($row -match '^(emulator-\d+)\s+device\s*$') {
            $serial = $Matches[1]
            if ((Get-AvdName $serial) -eq $Avd) {
                Open-Letec $serial
                return
            }
        }
    }

    $port = 15554..15616 | Where-Object { $_ % 2 -eq 0 -and (Test-PortPair $_) } | Select-Object -First 1
    if (!$port) { throw "Aucune paire de ports disponible pour l’émulateur." }
    $process = Start-Process -FilePath $emulator -ArgumentList '-avd', $Avd, '-port', $port, '-no-snapshot-load' -PassThru -WindowStyle Normal
    for ($attempt = 0; $attempt -lt 90; $attempt++) {
        $process.Refresh()
        if ($process.HasExited -and $process.ExitCode -ne 0) { throw "Arrêt de l’émulateur (code $($process.ExitCode))." }
        $devices = & $adb devices
        if ($devices -match "^emulator-$port\s+device\s*$") {
            Open-Letec "emulator-$port"
            return
        }
        Start-Sleep -Seconds 2
    }
    throw "Android n’a pas terminé son démarrage dans le délai attendu."
} finally {
    $startupLock.ReleaseMutex()
    $startupLock.Dispose()
}
