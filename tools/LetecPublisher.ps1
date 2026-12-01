<#
  Publier LETEC+ : signe une APK avec la clé de release et la publie sur GitHub pour que les apps installées
  se mettent à jour d'elles-mêmes.

  Fenêtre :   double-clic sur Publier-LETEC.cmd (à la racine du projet)
  Console :   powershell -File tools\LetecPublisher.ps1 -Apk chemin\app.apk -Notes "..." -Publish
              powershell -File tools\LetecPublisher.ps1 -Build -Notes "..." -Publish
              (sans -Publish : tout est préparé et vérifié dans dist\, rien n'est envoyé)

  La clé reste sur ce PC (%USERPROFILE%\.letec\release.properties). Sauvegarde ce dossier : sans lui, les apps
  installées ne peuvent plus être mises à jour.
#>
param(
    [string]$Apk,
    [switch]$Build,
    [string]$Notes = '',
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'
if (!$env:JAVA_HOME -and (Test-Path 'C:\Program Files\Android\Android Studio\jbr')) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }
$Repo = 'vidgame/letec-plus'
$Package = 'be.letecplus'
$Root = Split-Path -Parent $PSScriptRoot
$Dist = Join-Path $Root 'dist'
$Gui = -not ($Apk -or $Build)
$script:LogBox = $null

function Write-Log([string]$Text) {
    if ($script:LogBox) {
        $script:LogBox.AppendText($Text + [Environment]::NewLine)
        [System.Windows.Forms.Application]::DoEvents()
    } else { Write-Host $Text }
}

function Get-SigningConfig {
    $path = if ($env:LETEC_RELEASE_PROPERTIES) { $env:LETEC_RELEASE_PROPERTIES } else { Join-Path $env:USERPROFILE '.letec\release.properties' }
    if (!(Test-Path -LiteralPath $path)) { throw "Clé de signature introuvable ($path)." }
    $config = @{}
    foreach ($line in Get-Content -LiteralPath $path) {
        if ($line -match '^\s*([A-Za-z]+)\s*=\s*(.*)$') { $config[$Matches[1]] = $Matches[2].Trim() }
    }
    foreach ($key in 'storeFile', 'storePassword', 'keyAlias', 'keyPassword') {
        if (!$config[$key]) { throw "release.properties : $key manquant." }
    }
    if (!(Test-Path -LiteralPath $config.storeFile)) { throw "Fichier de clé introuvable : $($config.storeFile)" }
    $config
}

function Get-BuildTools {
    $sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
    $dir = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory |
        Where-Object { Test-Path (Join-Path $_.FullName 'apksigner.bat') } |
        Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } | Select-Object -Last 1
    if (!$dir) { throw "Android build-tools introuvables dans $sdk." }
    @{
        Aapt2 = Join-Path $dir.FullName 'aapt2.exe'
        Apksigner = Join-Path $dir.FullName 'apksigner.bat'
        Zipalign = Join-Path $dir.FullName 'zipalign.exe'
    }
}

# Runs a program, keeps the window responsive and returns its exit code and output.
function Invoke-Tool([string]$File, [string[]]$Arguments, [switch]$Quiet, [hashtable]$Environment = @{}) {
    $out = [IO.Path]::GetTempFileName()
    $err = [IO.Path]::GetTempFileName()
    $quoted = ($Arguments | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
    $saved = @{}
    foreach ($name in $Environment.Keys) { $saved[$name] = [Environment]::GetEnvironmentVariable($name); [Environment]::SetEnvironmentVariable($name, $Environment[$name]) }
    try {
        $process = Start-Process -FilePath $File -ArgumentList $quoted -NoNewWindow -PassThru -WorkingDirectory $Root `
            -RedirectStandardOutput $out -RedirectStandardError $err
        $null = $process.Handle  # keeps the exit code readable once the process has exited
        $shown = 0
        while (!$process.HasExited) {
            if ($script:LogBox) { [System.Windows.Forms.Application]::DoEvents() }
            Start-Sleep -Milliseconds 150
            if (!$Quiet) {
                $lines = @(Get-Content $out -ErrorAction SilentlyContinue)
                for (; $shown -lt $lines.Count; $shown++) { if ($lines[$shown].Trim()) { Write-Log ('  ' + $lines[$shown]) } }
            }
        }
        $process.WaitForExit()
        $errors = @(Get-Content $err -ErrorAction SilentlyContinue)
        $output = @(Get-Content $out -ErrorAction SilentlyContinue) + $errors
        if (!$Quiet) {
            $lines = @(Get-Content $out -ErrorAction SilentlyContinue)
            for (; $shown -lt $lines.Count; $shown++) { if ($lines[$shown].Trim()) { Write-Log ('  ' + $lines[$shown]) } }
            if ($process.ExitCode -ne 0) {
                $errors | Where-Object { $_.Trim() -and $_ -notmatch '^w: ' } | Select-Object -Last 25 | ForEach-Object { Write-Log ('  ' + $_) }
            }
        }
        @{ Code = $process.ExitCode; Output = $output }
    } finally {
        foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
        Remove-Item $out, $err -ErrorAction SilentlyContinue
    }
}

function Get-ApkInfo([string]$Path, $Tools) {
    # aapt2 may exit with an error code on Windows even after printing the package line: rely on its output.
    $badging = Invoke-Tool $Tools.Aapt2 @('dump', 'badging', $Path) -Quiet
    $text = $badging.Output -join "`n"
    if ($text -notmatch "package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'") { throw "Ce fichier n'est pas une APK lisible." }
    $info = @{ Package = $Matches[1]; Code = [int]$Matches[2]; Name = $Matches[3]; Debuggable = $text -match 'application-debuggable' }
    $certs = Invoke-Tool $Tools.Apksigner @('verify', '--print-certs', $Path) -Quiet
    $info.Signer = ($certs.Output | Select-String 'certificate SHA-256 digest: ([0-9a-f]+)' | Select-Object -First 1 |
        ForEach-Object { $_.Matches[0].Groups[1].Value })
    $info
}

# Latest version published on GitHub, or $null when there is no release yet.
function Get-PublishedVersion {
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('letec-latest-' + [guid]::NewGuid())
    New-Item -ItemType Directory $temp | Out-Null
    try {
        $result = Invoke-Tool 'gh' @('release', 'download', '--repo', $Repo, '--pattern', 'update.json', '--dir', $temp) -Quiet
        $file = Join-Path $temp 'update.json'
        if ($result.Code -ne 0 -or !(Test-Path $file)) { return $null }
        Get-Content $file -Raw | ConvertFrom-Json
    } finally { Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue }
}

function Get-NextVersion($Published) {
    $gradle = Get-Content (Join-Path $Root 'app\build.gradle.kts') -Raw
    $code = [int]([regex]::Match($gradle, 'letecVersionCode"\)\.orNull\?\.toInt\(\)\s*\?:\s*(\d+)').Groups[1].Value)
    $name = [regex]::Match($gradle, 'letecVersionName"\)\.orNull\s*\?:\s*"([^"]+)"').Groups[1].Value
    if (!$code -or !$name) { throw 'Version par défaut introuvable dans app\build.gradle.kts.' }
    if ($Published -and $Published.versionCode -ge $code) {
        $code = [int]$Published.versionCode + 1
        $parts = @(([string]$Published.versionName).Split('.') | ForEach-Object { [int]($_ -replace '\D', '') })
        while ($parts.Count -lt 3) { $parts += 0 }
        $parts[2]++
        $name = ($parts[0..2] -join '.')
    }
    @{ Code = $code; Name = $name }
}

function Invoke-BuildFromSource($Published) {
    $version = Get-NextVersion $Published
    Write-Log "Compilation de LETEC+ $($version.Name) ($($version.Code)) depuis le projet… (quelques minutes)"
    if (!$env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }
    $result = Invoke-Tool 'cmd.exe' @('/c', (Join-Path $Root 'gradlew.bat'), 'testDebugUnitTest', 'assembleRelease', '--console=plain', '-q',
        "-PletecVersionCode=$($version.Code)", "-PletecVersionName=$($version.Name)")
    if ($result.Code -ne 0) { throw 'La compilation a échoué (voir le journal).' }
    $apk = Join-Path $Root 'app\build\outputs\apk\release\app-release.apk'
    if (!(Test-Path $apk)) { throw 'APK de release introuvable après la compilation.' }
    $apk
}

# Checks an APK against the published version; returns its information.
function Test-Candidate([string]$Path, $Published, $Tools) {
    $info = Get-ApkInfo $Path $Tools
    Write-Log "APK : $($info.Package) $($info.Name) (versionCode $($info.Code))"
    if ($info.Package -ne $Package) { throw "Ce n'est pas LETEC+ ($($info.Package))." }
    if ($info.Debuggable) {
        throw "C'est une APK de debug : elle ne peut pas être publiée. Compile une release (Build > Generate Signed App Bundle / APK, variante release) ou utilise « Compiler depuis le projet »."
    }
    if ($Published -and $info.Code -le [int]$Published.versionCode) {
        throw "La version $($info.Name) ($($info.Code)) n'est pas plus récente que celle publiée ($($Published.versionName), $($Published.versionCode)). Augmente versionCode."
    }
    $exists = Invoke-Tool 'gh' @('release', 'view', "v$($info.Name)", '--repo', $Repo) -Quiet
    if ($exists.Code -eq 0) { throw "La release v$($info.Name) existe déjà sur GitHub : change versionName." }
    $info
}

# Aligns and signs with the release key (replacing any previous signature), then verifies.
function Invoke-Sign([string]$Path, $Info, $Tools) {
    $config = Get-SigningConfig
    New-Item -ItemType Directory -Force $Dist | Out-Null
    $aligned = Join-Path $Dist 'aligned.apk'
    $signed = Join-Path $Dist "LETEC-plus-$($Info.Name).apk"
    Write-Log 'Alignement et signature avec la clé de release…'
    $align = Invoke-Tool $Tools.Zipalign @('-f', '-p', '4', $Path, $aligned) -Quiet
    if ($align.Code -ne 0) { throw "zipalign a échoué : $($align.Output -join ' ')" }
    $sign = Invoke-Tool $Tools.Apksigner @('sign', '--ks', $config.storeFile, '--ks-key-alias', $config.keyAlias,
        '--ks-pass', 'env:LETEC_KS_PASS', '--key-pass', 'env:LETEC_KEY_PASS', '--out', $signed, $aligned) -Quiet `
        -Environment @{ LETEC_KS_PASS = $config.storePassword; LETEC_KEY_PASS = $config.keyPassword }
    Remove-Item $aligned -ErrorAction SilentlyContinue
    if ($sign.Code -ne 0) { throw "La signature a échoué : $($sign.Output -join ' ')" }
    $check = Get-ApkInfo $signed $Tools
    if (!$check.Signer -or $check.Package -ne $Info.Package -or $check.Code -ne $Info.Code) { throw "L'APK signée ne passe pas la vérification." }
    Write-Log "Signée : certificat SHA-256 $($check.Signer)"
    @{ Path = $signed; Signer = $check.Signer }
}

function Publish-Release($Signed, $Info, [string]$ReleaseNotes, [bool]$Send) {
    $hash = (Get-FileHash $Signed.Path -Algorithm SHA256).Hash.ToLowerInvariant()
    $size = (Get-Item $Signed.Path).Length
    $tag = "v$($Info.Name)"
    $asset = Split-Path $Signed.Path -Leaf
    $notesText = if ($ReleaseNotes.Trim()) { $ReleaseNotes.Trim() } else { 'Améliorations et corrections.' }
    $update = [ordered]@{
        versionCode = $Info.Code
        versionName = $Info.Name
        url = "https://github.com/$Repo/releases/download/$tag/$asset"
        sha256 = $hash
        size = $size
        notes = $notesText
    }
    $json = Join-Path $Dist 'update.json'
    [IO.File]::WriteAllText($json, ($update | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Write-Log "Prêt : $asset ($([math]::Round($size / 1MB, 1)) Mo), SHA-256 $hash"
    if (!$Send) {
        Write-Log "Test uniquement : rien n'a été publié. Fichiers dans $Dist"
        return $null
    }
    Write-Log "Publication de la release $tag sur GitHub…"
    $notesFile = Join-Path $Dist 'notes.md'
    [IO.File]::WriteAllText($notesFile, $notesText, (New-Object Text.UTF8Encoding $false))
    $result = Invoke-Tool 'gh' @('release', 'create', $tag, $Signed.Path, $json, '--repo', $Repo,
        '--title', "LETEC+ $($Info.Name)", '--notes-file', $notesFile)
    if ($result.Code -ne 0) { throw "La création de la release a échoué : $($result.Output -join ' ')" }
    $url = "https://github.com/$Repo/releases/tag/$tag"
    Write-Log "Publiée : $url"
    Write-Log 'Les apps installées la proposeront à leur prochaine vérification (au lancement, ou chaque jour sur Wi-Fi).'
    $url
}

function Invoke-Pipeline([string]$ApkPath, [bool]$FromSource, [string]$ReleaseNotes, [bool]$Send) {
    $tools = Get-BuildTools
    Get-SigningConfig | Out-Null
    Write-Log 'Lecture de la dernière version publiée…'
    $published = Get-PublishedVersion
    Write-Log $(if ($published) { "Dernière version publiée : $($published.versionName) ($($published.versionCode))" } else { 'Aucune version publiée pour le moment.' })
    if ($FromSource) { $ApkPath = Invoke-BuildFromSource $published }
    $info = Test-Candidate $ApkPath $published $tools
    $signed = Invoke-Sign $ApkPath $info $tools
    Publish-Release $signed $info $ReleaseNotes $Send
}

if (!$Gui) {
    Invoke-Pipeline $Apk $Build.IsPresent $Notes $Publish.IsPresent | Out-Null
    return
}

# ---------- Fenêtre ----------
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$font = New-Object System.Drawing.Font('Segoe UI', 10)
$form = New-Object System.Windows.Forms.Form -Property @{
    Text = 'Publier LETEC+'; Size = New-Object System.Drawing.Size(720, 700); StartPosition = 'CenterScreen'
    Font = $font; MinimumSize = New-Object System.Drawing.Size(620, 600); AllowDrop = $true
}
$title = New-Object System.Windows.Forms.Label -Property @{
    Text = 'Glisse une APK ici, ou compile depuis le projet.'; AutoSize = $true; Location = '16,14'
    Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
}
$published = New-Object System.Windows.Forms.Label -Property @{ Text = 'Dernière version publiée : …'; AutoSize = $true; Location = '16,44' }
$choose = New-Object System.Windows.Forms.Button -Property @{ Text = 'Choisir une APK…'; Location = '16,74'; Size = '200,36' }
$buildButton = New-Object System.Windows.Forms.Button -Property @{ Text = 'Compiler depuis le projet'; Location = '226,74'; Size = '220,36' }
$selected = New-Object System.Windows.Forms.Label -Property @{ Text = 'Aucune APK choisie.'; Location = '16,120'; Size = '670,40'; Anchor = 'Top,Left,Right' }
$notesLabel = New-Object System.Windows.Forms.Label -Property @{ Text = "Notes de version (affichées dans l'app) :"; AutoSize = $true; Location = '16,166' }
$notesBox = New-Object System.Windows.Forms.TextBox -Property @{
    Multiline = $true; ScrollBars = 'Vertical'; Location = '16,190'; Size = '670,90'; Anchor = 'Top,Left,Right'; Text = $Notes
}
$testOnly = New-Object System.Windows.Forms.CheckBox -Property @{ Text = 'Test : tout préparer sans publier'; AutoSize = $true; Location = '16,290' }
$go = New-Object System.Windows.Forms.Button -Property @{
    Text = 'Signer et publier'; Location = '486,284'; Size = '200,40'; Anchor = 'Top,Right'; Enabled = $false
    Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
}
$progress = New-Object System.Windows.Forms.ProgressBar -Property @{ Location = '16,334'; Size = '670,8'; Anchor = 'Top,Left,Right'; Style = 'Marquee'; Visible = $false }
$log = New-Object System.Windows.Forms.TextBox -Property @{
    Multiline = $true; ReadOnly = $true; ScrollBars = 'Vertical'; Location = '16,350'; Size = '670,250'
    Anchor = 'Top,Bottom,Left,Right'; Font = New-Object System.Drawing.Font('Consolas', 9); BackColor = [System.Drawing.Color]::White
}
$link = New-Object System.Windows.Forms.LinkLabel -Property @{ Text = ''; AutoSize = $true; Location = '16,610'; Anchor = 'Bottom,Left'; Visible = $false }
$form.Controls.AddRange(@($title, $published, $choose, $buildButton, $selected, $notesLabel, $notesBox, $testOnly, $go, $progress, $log, $link))
$script:LogBox = $log
$script:ChosenApk = $null
$script:FromSource = $false

function Set-Busy([bool]$Busy) {
    foreach ($control in $choose, $buildButton, $go, $notesBox, $testOnly) { $control.Enabled = -not $Busy }
    if (-not $Busy) { $go.Enabled = [bool]($script:ChosenApk -or $script:FromSource) }
    $progress.Visible = $Busy
    $form.Cursor = if ($Busy) { 'WaitCursor' } else { 'Default' }
    [System.Windows.Forms.Application]::DoEvents()
}

function Select-Apk([string]$Path) {
    $script:ChosenApk = $null
    $script:FromSource = $false
    $go.Enabled = $false
    try {
        Set-Busy $true
        $info = Get-ApkInfo $Path (Get-BuildTools)
        $state = if ($info.Debuggable) { ' — APK de debug, non publiable' } else { '' }
        $selected.Text = "$(Split-Path $Path -Leaf) : $($info.Package) $($info.Name) (versionCode $($info.Code))$state"
        if (!$info.Debuggable -and $info.Package -eq $Package) { $script:ChosenApk = $Path }
        else { Write-Log "Cette APK ne peut pas être publiée$state." }
    } catch {
        $selected.Text = "$(Split-Path $Path -Leaf) : illisible"
        Write-Log "Erreur : $($_.Exception.Message)"
    } finally { Set-Busy $false }
}

$choose.Add_Click({
    $dialog = New-Object System.Windows.Forms.OpenFileDialog -Property @{ Filter = 'APK Android (*.apk)|*.apk'; Title = 'Choisir une APK de LETEC+' }
    $release = Join-Path $Root 'app\build\outputs\apk\release'
    if (Test-Path $release) { $dialog.InitialDirectory = $release }
    if ($dialog.ShowDialog($form) -eq 'OK') { Select-Apk $dialog.FileName }
})
$form.Add_DragEnter({ if ($_.Data.GetDataPresent([Windows.Forms.DataFormats]::FileDrop)) { $_.Effect = 'Copy' } })
$form.Add_DragDrop({
    $files = $_.Data.GetData([Windows.Forms.DataFormats]::FileDrop)
    $apkFile = $files | Where-Object { $_ -like '*.apk' } | Select-Object -First 1
    if ($apkFile) { Select-Apk $apkFile } else { Write-Log 'Dépose un fichier .apk.' }
})
$buildButton.Add_Click({
    $script:ChosenApk = $null
    $script:FromSource = $true
    $selected.Text = 'Compilation depuis le projet : la version sera augmentée automatiquement.'
    $go.Enabled = $true
})
$go.Add_Click({
    $send = -not $testOnly.Checked
    if ($send) {
        $answer = [System.Windows.Forms.MessageBox]::Show($form,
            "Publier cette version sur GitHub ? Elle sera proposée à toutes les apps installées.",
            'Publier LETEC+', 'YesNo', 'Question')
        if ($answer -ne 'Yes') { return }
    }
    $link.Visible = $false
    Set-Busy $true
    try {
        $url = Invoke-Pipeline $script:ChosenApk $script:FromSource $notesBox.Text $send
        if ($url) { $link.Text = $url; $link.Visible = $true }
        [System.Windows.Forms.MessageBox]::Show($form, $(if ($url) { "Publiée :`n$url" } else { 'Test terminé : tout est prêt dans dist\.' }),
            'Publier LETEC+', 'OK', 'Information') | Out-Null
    } catch {
        Write-Log "Erreur : $($_.Exception.Message)"
        [System.Windows.Forms.MessageBox]::Show($form, $_.Exception.Message, 'Publication impossible', 'OK', 'Error') | Out-Null
    } finally { Set-Busy $false }
})
$link.Add_LinkClicked({ Start-Process $link.Text })
$form.Add_Shown({
    try {
        Get-SigningConfig | Out-Null
        $latest = Get-PublishedVersion
        $published.Text = if ($latest) { "Dernière version publiée : $($latest.versionName) (versionCode $($latest.versionCode))" } else { 'Aucune version publiée pour le moment.' }
    } catch {
        $published.Text = "Attention : $($_.Exception.Message)"
    }
})
[void]$form.ShowDialog()
