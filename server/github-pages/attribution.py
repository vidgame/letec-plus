"""Add the TEC attribution page to the generated GitHub Pages site."""

from datetime import date
import json
from pathlib import Path


root = Path("publication")
with (root / "schedule/v1/manifest.json").open(encoding="utf-8") as source:
    published = date.fromisoformat(json.load(source)["published"])
(root / "index.html").write_text(
    f"""<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<title>Horaires TEC pour LETEC+</title>
<h1>Horaires TEC pour LETEC+</h1>
<p>Source : LETEC – Open Data – {published:%d/%m/%Y}.</p>
<p>Données publiées par LETEC et découpées en blocs compressés par LETEC+.</p>
<p><a href="https://data.belgianmobility.io/fr/data.html?agency=tec">Source officielle</a> ·
<a href="https://creativecommons.org/licenses/by/4.0/">Licence CC BY 4.0</a> ·
<a href="schedule/v1/manifest.json">Catalogue des blocs</a></p>
</html>
""",
    encoding="utf-8",
)
