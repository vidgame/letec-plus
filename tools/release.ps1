# Builds a signed LETEC+ release and, with -Publish, publishes it on GitHub so installed apps update themselves.
#
#   powershell -File tools\release.ps1 -Notes "Corrections"            # build and check only (dist\)
#   powershell -File tools\release.ps1 -Notes "Corrections" -Publish   # also create the GitHub release
#
# Before each release, raise versionCode and versionName in app\build.gradle.kts: apps only install a higher
# versionCode. The signing key stays on this PC (%USERPROFILE%\.letec, see release.properties); back it up:
# without it, installed apps can no longer be updated.
param(
    [string]$Notes = "",
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$properties = if ($env:LETEC_RELEASE_PROPERTIES) { $env:LETEC_RELEASE_PROPERTIES } else { Join-Path $env:USERPROFILE '.letec\release.properties' }
if (!(Test-Path -LiteralPath $properties)) { throw "Clé de signature introuvable : $properties" }

$gradle = Get-Content 'app\build.gradle.kts' -Raw
$code = [int]([regex]::Match($gradle, 'versionCode\s*=\s*(\d+)').Groups[1].Value)
$name = [regex]::Match($gradle, 'versionName\s*=\s*"([^"]+)"').Groups[1].Value
if (!$code -or !$name) { throw 'versionCode ou versionName introuvable dans app\build.gradle.kts' }
$tag = "v$name"

if ($Publish) {
    $status = git status --porcelain
    if ($status) { throw 'Le dépôt a des modifications non commitées : commite-les avant de publier.' }
    gh release view $tag --repo vidgame/letec-plus 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { throw "La release $tag existe déjà : augmente versionCode et versionName." }
}

if (!$env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }
& .\gradlew.bat clean testDebugUnitTest assembleRelease --console=plain -q
if ($LASTEXITCODE) { throw 'La compilation de la release a échoué.' }

$apk = 'app\build\outputs\apk\release\app-release.apk'
if (!(Test-Path $apk)) { throw "APK de release introuvable ($apk). La clé de signature est-elle configurée ?" }

$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$apksigner = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory | Sort-Object { [version]($_.Name -replace '[^0-9.].*$', '') } |
    Select-Object -Last 1 | ForEach-Object { Join-Path $_.FullName 'apksigner.bat' }
& $apksigner verify --print-certs $apk | Select-String 'SHA-256'
if ($LASTEXITCODE) { throw "La signature de l'APK est invalide." }

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$asset = "LETEC-plus-$name.apk"
$target = Join-Path $dist $asset
Copy-Item $apk $target -Force
$hash = (Get-FileHash $target -Algorithm SHA256).Hash.ToLowerInvariant()
$size = (Get-Item $target).Length
$update = [ordered]@{
    versionCode = $code
    versionName = $name
    url = "https://github.com/vidgame/letec-plus/releases/download/$tag/$asset"
    sha256 = $hash
    size = $size
    notes = $Notes
}
$json = Join-Path $dist 'update.json'
[IO.File]::WriteAllText($json, ($update | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
Write-Host "LETEC+ $name ($code) prête : $target ($([math]::Round($size / 1MB, 1)) Mo), SHA-256 $hash"

if ($Publish) {
    $body = if ($Notes) { $Notes } else { "LETEC+ $name" }
    gh release create $tag $target $json --repo vidgame/letec-plus --title "LETEC+ $name" --notes $body
    if ($LASTEXITCODE) { throw 'La création de la release GitHub a échoué.' }
    Write-Host "Publiée : les apps installées la proposeront à leur prochaine vérification."
}
