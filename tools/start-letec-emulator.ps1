param([string]$Avd = 'Letec_Pixel_9')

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
            if ((& $adb -s $serial emu avd name | Select-Object -First 1) -eq $Avd) {
                Write-Host "$Avd est déjà disponible dans Android Studio ($serial)."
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
            if ((& $adb -s "emulator-$port" shell getprop sys.boot_completed) -eq '1') {
                Write-Host "$Avd est prêt dans Android Studio (emulator-$port)."
                return
            }
        }
        Start-Sleep -Seconds 2
    }
    throw "Android n’a pas terminé son démarrage dans le délai attendu."
} finally {
    $startupLock.ReleaseMutex()
    $startupLock.Dispose()
}
