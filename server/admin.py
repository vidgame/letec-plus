import base64
import hmac
import json
import secrets
from html import escape

from . import APP_NAME


MAX_SETTINGS_BYTES = 8192
STAT_LABELS = {
    "upstream_calls": "Appels au fournisseur",
    "cache_hits": "Réponses du cache",
    "rate_limited": "Appels limités",
    "upstream_errors": "Erreurs du fournisseur",
}


def handle_admin(handler, state, path):
    if path != "/admin" and not path.startswith("/admin/"):
        return False

    password = state.admin_password
    if not password:
        send_json(handler, 404, {"error": "Page introuvable."})
    elif not authorized(handler.headers.get("Authorization", ""), password):
        send_json(
            handler,
            401,
            {"error": "Identifiants administrateur requis."},
            (("WWW-Authenticate", f'Basic realm="{APP_NAME}", charset="UTF-8"'),),
        )
    elif path in ("/admin", "/admin/") and handler.command == "GET":
        nonce = secrets.token_urlsafe(24)
        content = dashboard(state.get_admin_snapshot(), nonce).encode("utf-8")
        policy = (
            f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
            "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
        )
        send_response(handler, 200, "text/html; charset=utf-8", content, (
            ("Content-Security-Policy", policy),
        ))
    elif path == "/admin/settings" and handler.command == "POST":
        update_settings(handler, state)
    elif path in ("/admin", "/admin/", "/admin/settings"):
        allowed = "POST" if path == "/admin/settings" else "GET"
        send_json(handler, 405, {"error": "Méthode non autorisée."}, (("Allow", allowed),))
    else:
        send_json(handler, 404, {"error": "Page introuvable."})
    return True


def authorized(header, password):
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "basic":
        return False
    try:
        credential = base64.b64decode(token, validate=True)
    except ValueError:
        return False
    return hmac.compare_digest(credential, f"admin:{password}".encode("utf-8"))


def update_settings(handler, state):
    if handler.headers.get("X-Letec-Admin") != "1":
        send_json(handler, 403, {"error": "En-tête de protection manquant."})
        return
    if handler.headers.get_content_type() != "application/json":
        send_json(handler, 415, {"error": "Le format JSON est requis."})
        return

    try:
        length = int(handler.headers.get("Content-Length", "0"))
    except ValueError:
        send_json(handler, 400, {"error": "Longueur de requête invalide."})
        return
    if length > MAX_SETTINGS_BYTES:
        send_json(handler, 413, {"error": "Requête trop volumineuse."})
        return
    if length <= 0 or handler.headers.get("Transfer-Encoding"):
        send_json(handler, 400, {"error": "Longueur de requête invalide."})
        return

    try:
        body = handler.rfile.read(length)
        if len(body) != length:
            raise ValueError
        data = json.loads(body)
        if not isinstance(data, dict) or set(data) != {"provider", "changes"}:
            raise ValueError
        provider, changes = data["provider"], data["changes"]
        if not isinstance(provider, str) or not isinstance(changes, dict):
            raise ValueError
        state.update_admin_settings(provider, changes)
    except (ValueError, RecursionError):
        send_json(handler, 400, {"error": "Paramètres invalides. Vérifie les valeurs saisies."})
        return
    except OSError:
        send_json(handler, 503, {"error": "Enregistrement indisponible. Réessaie plus tard."})
        return
    send_json(handler, 200, {"ok": True})


def send_json(handler, status, data, extra_headers=()):
    body = json.dumps(data, ensure_ascii=False).encode("utf-8")
    send_response(handler, status, "application/json; charset=utf-8", body, extra_headers)


def send_response(handler, status, content_type, body, extra_headers):
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("X-Frame-Options", "DENY")
    handler.send_header("Referrer-Policy", "no-referrer")
    handler.send_header("Connection", "close")
    handler.close_connection = True
    for name, value in extra_headers:
        handler.send_header(name, value)
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(body)


def dashboard(snapshot, nonce):
    providers = "".join(provider_form(name, values) for name, values in snapshot["providers"].items())
    return f"""<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Administration · {APP_NAME}</title>
<style nonce="{nonce}">
* {{ box-sizing: border-box; }}
body {{ margin: 0; background: #f5f5ef; color: #1e2421; font: 16px/1.5 Inter, system-ui, sans-serif; }}
main {{ width: min(860px, 100%); margin: 0 auto; padding: 2.5rem 1rem; }}
header, .provider-heading {{ display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }}
h1, h2, p {{ margin: 0; }}
h1 {{ font-size: clamp(1.8rem, 6vw, 2.6rem); line-height: 1.15; letter-spacing: -.035em; }}
h2 {{ font-size: 1.4rem; }}
a {{ color: #1e2421; text-underline-offset: .2em; }}
section {{ background: #fff; border: 1px solid #dadcd4; border-radius: .9rem; margin-top: 1.5rem; padding: clamp(1rem, 4vw, 1.6rem); }}
dl {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: .6rem; margin: .75rem 0 1.5rem; }}
dl div {{ background: #f5f5ef; padding: .65rem .75rem; border-radius: .5rem; }}
dt, small, .key-state {{ color: #515950; font-size: .875rem; }}
dd {{ font-weight: 650; font-size: 1.3rem; margin: 0; }}
fieldset {{ border: 0; border-top: 1px solid #dadcd4; margin: 1rem 0; min-width: 0; padding: 1rem 0 0; }}
legend {{ font-weight: 650; padding: 0 .5rem 0 0; }}
.fields {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); gap: 1rem; }}
.field {{ display: grid; align-content: start; gap: .25rem; }}
.check {{ display: flex; align-items: center; gap: .45rem; }}
input, button {{ font: inherit; }}
input[type="number"], input[type="password"] {{ width: 100%; min-height: 2.5rem; border: 1px solid #848b7e; border-radius: .35rem; padding: .35rem .55rem; }}
input[type="checkbox"] {{ width: 1.1rem; height: 1.1rem; accent-color: #354531; }}
input:focus-visible, a:focus-visible, button:focus-visible {{ outline: 2px solid #354531; outline-offset: 3px; }}
.actions {{ display: flex; align-items: center; flex-wrap: wrap; gap: .6rem 1rem; }}
button {{ background: #f7d95c; color: #1e2421; border: 1px solid #dfc14b; border-radius: .45rem; padding: .55rem .9rem; font-weight: 650; cursor: pointer; }}
button:disabled {{ opacity: .6; cursor: wait; }}
.status {{ color: #9a2727; }}
</style>
</head>
<body>
<main>
<header><h1>Administration {APP_NAME}</h1><a href="/admin">Actualiser</a></header>
<noscript><p>Active JavaScript pour enregistrer les réglages.</p></noscript>
{providers}
</main>
<script nonce="{nonce}">
for (const form of document.querySelectorAll('form')) {{
    const fields = form.elements;
    const status = form.querySelector('.status');
    fields.remove_key.addEventListener('change', () => {{
        fields.api_key.disabled = fields.remove_key.checked;
    }});
    form.addEventListener('submit', async (event) => {{
        event.preventDefault();
        const changes = {{
            enabled: fields.enabled.checked,
            min_interval_seconds: fields.min_interval_seconds.valueAsNumber,
            cache_ttl_seconds: fields.cache_ttl_seconds.valueAsNumber,
            alert_cache_seconds: fields.alert_cache_seconds.valueAsNumber,
            max_calls_per_minute: fields.max_calls_per_minute.valueAsNumber
        }};
        if (fields.remove_key.checked) changes.api_key = '';
        else if (fields.api_key.value.trim()) changes.api_key = fields.api_key.value.trim();

        const submit = form.querySelector('button');
        submit.disabled = true;
        status.textContent = '';
        try {{
            const response = await fetch('/admin/settings', {{
                method: 'POST',
                headers: {{'Content-Type': 'application/json', 'X-Letec-Admin': '1'}},
                body: JSON.stringify({{provider: form.dataset.provider, changes}})
            }});
            if (response.ok) {{
                fields.api_key.value = '';
                window.location.reload();
                return;
            }}
            const error = await response.json();
            status.textContent = error.error;
        }} catch {{
            status.textContent = 'Connexion indisponible. Réessaie dans un instant.';
        }}
        submit.disabled = false;
    }});
}}
</script>
</body>
</html>"""


def provider_form(provider, values):
    name = "Belgian Mobility (TEC)" if provider == "bmc" else escape(provider)
    key_state = "Clé configurée" if values["key_configured"] else "Accès public"
    checked = "checked" if values["enabled"] else ""
    stats = "".join(
        f"<div><dt>{label}</dt><dd>{escape(str(values['stats'].get(field, 0)))}</dd></div>"
        for field, label in STAT_LABELS.items()
    )
    min_interval = escape(str(values["min_interval_seconds"]))
    cache_ttl = escape(str(values["cache_ttl_seconds"]))
    alert_cache = escape(str(values["alert_cache_seconds"]))
    max_calls = escape(str(values["max_calls_per_minute"]))
    return f"""<section>
<div class="provider-heading"><h2>{name}</h2><span class="key-state">{key_state}</span></div>
<dl>{stats}</dl>
<form method="post" action="/admin/settings" data-provider="{escape(provider)}" autocomplete="off">
  <label class="check"><input type="checkbox" name="enabled" {checked}> Activer les appels au fournisseur</label>
  <fieldset>
    <legend>Fréquence et cache</legend>
    <div class="fields">
      <label class="field">Intervalle minimal (s)
        <input type="number" name="min_interval_seconds" min="0" max="86400" value="{min_interval}" required>
        <small>Temps entre deux appels, de 0 à 86 400 s.</small>
      </label>
      <label class="field">Cache du direct (s)
        <input type="number" name="cache_ttl_seconds" min="0" max="86400" value="{cache_ttl}" required>
        <small>Positions et prévisions, de 0 à 86 400 s. Zéro désactive le cache.</small>
      </label>
      <label class="field">Cache des alertes (s)
        <input type="number" name="alert_cache_seconds" min="0" max="86400" value="{alert_cache}" required>
        <small>Perturbations, 600 s par défaut.</small>
      </label>
      <label class="field">Plafond par minute
        <input type="number" name="max_calls_per_minute" min="1" max="600" value="{max_calls}" required>
        <small>De 1 à 600 appels. L’accès public est aussi limité à 80 appels sur 24 h glissantes.</small>
      </label>
    </div>
  </fieldset>
  <fieldset>
    <legend>Clé API</legend>
    <label class="field">Nouvelle clé
      <input type="password" name="api_key" maxlength="512" autocomplete="new-password" autocapitalize="off" spellcheck="false">
      <small>Laisse ce champ vide pour conserver la configuration actuelle.</small>
    </label>
    <label class="check"><input type="checkbox" name="remove_key"> Supprimer la clé et utiliser l’accès public</label>
  </fieldset>
  <div class="actions"><button type="submit">Enregistrer</button><output class="status" role="status"></output></div>
</form>
</section>"""
