"""Add the TEC attribution page to the generated GitHub Pages site."""

from datetime import date
import json
from pathlib import Path


# Same name as server/__init__.py, repeated here: this file runs on its own in the letec-horaires repository.
APP_NAME = "Halte"
SITE_URL = "https://halte.norlide.com/"

root = Path("publication")
with (root / "schedule/v2/manifest.json").open(encoding="utf-8") as source:
    published = date.fromisoformat(json.load(source)["published"])
(root / "index.html").write_text(
    f"""<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Horaires TEC pour {APP_NAME}</title>
<h1>Horaires TEC pour {APP_NAME}</h1>
<p>Ces fichiers alimentent <a href="{SITE_URL}">{APP_NAME}, l’app des horaires TEC, STIB et De Lijn en Belgique</a>, créée par <a href="https://norlide.com/">Norlide</a>. Pour consulter les horaires, <a href="{SITE_URL}app/">ouvrez l’app</a>.</p>
<p>Source : LETEC – Open Data – {published:%d/%m/%Y}.</p>
<p>Contient des données publiées à l’origine par LETEC, modifiées par {APP_NAME} (découpage en blocs compressés).</p>
<p>{APP_NAME} est un projet indépendant et non officiel, sans lien avec LETEC (TEC), l’OTW ou Belgian Mobility.</p>
<p><a href="https://data.belgianmobility.io/fr/data.html?agency=tec">Source officielle</a> ·
<a href="https://creativecommons.org/licenses/by/4.0/">Licence CC BY 4.0</a> ·
<a href="schedule/v2/manifest.json">Catalogue des blocs</a></p>
</html>
""",
    encoding="utf-8",
)
