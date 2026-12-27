# Les deux applications du projet (variantes « transit » et « legacy » de app\build.gradle.kts), pour les outils de ce dossier.
#   transit : l'application. Son identifiant est neutre et ne change jamais, quel que soit le nom affiché.
#   legacy  : dernière version de l'ancienne application (be.letecplus), qui annonce la nouvelle.
# Le nom affiché n'est écrit que dans les ressources Android (identity.xml) : il est lu ici, jamais recopié.
function Get-AppIdentity([bool]$Legacy) {
    $root = Split-Path -Parent $PSScriptRoot
    $flavor = if ($Legacy) { 'legacy' } else { 'transit' }
    $folder = if ($Legacy) { 'legacy' } else { 'main' }
    [xml]$resources = Get-Content -LiteralPath (Join-Path $root "app\src\$folder\res\values\identity.xml") -Raw -Encoding UTF8
    $name = [string]($resources.resources.string | Where-Object { $_.name -eq 'app_name' }).'#text'
    if (!$name) { throw "app_name introuvable dans app\src\$folder\res\values\identity.xml" }
    @{
        Flavor = $flavor
        Task = $flavor.Substring(0, 1).ToUpper() + $flavor.Substring(1)
        Name = $name
        Package = if ($Legacy) { 'be.letecplus' } else { 'com.norlide.transit' }
        # Fichier de mise à jour que lit cette application dans la dernière release, et celui de l'autre application.
        UpdateFile = if ($Legacy) { 'update.json' } else { 'update-transit.json' }
        OtherUpdateFile = if ($Legacy) { 'update-transit.json' } else { 'update.json' }
        FilePrefix = Get-FilePrefix $name
    }
}

# Nom de fichier tiré du nom affiché, sans accent ni signe : « LETEC+ » donne « LETEC-plus ».
function Get-FilePrefix([string]$Name) {
    $plain = -join ($Name.Replace('+', '-plus').Normalize('FormD').ToCharArray() |
        Where-Object { [Globalization.CharUnicodeInfo]::GetUnicodeCategory($_) -ne 'NonSpacingMark' })
    ($plain -replace '[^A-Za-z0-9]+', '-').Trim('-')
}
