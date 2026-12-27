import { MAX_HISTORY_DAYS } from "./delay-history.mjs";

// Displayed name of the app, provisional. Printable ASCII only: it is also sent in the WWW-Authenticate header.
// Same name in server/__init__.py for the Python relay.
export const APP_NAME = "Interligne";
// Same drawing as web/public/icon.svg.
const logo = `<svg class="logo" viewBox="0 0 512 512" aria-hidden="true"><rect width="512" height="512" rx="112" fill="#3154C9"/><g transform="translate(256 256) scale(1.2) translate(-256 -256)" stroke="#fff" fill="#3154C9"><path d="M118 306 306 118M206 394 394 206" stroke-width="40" stroke-linecap="round"/><circle cx="256" cy="168" r="38" stroke-width="28"/><circle cx="256" cy="344" r="38" stroke-width="28"/></g></svg>`;

const metrics = [
  ["upstream_calls", "Appels Belgian Mobility", "#9c2679"],
  ["cache_hits", "Réponses du cache", "#236a60"],
  ["rate_limited", "Réponses 429", "#9a5813"],
  ["upstream_errors", "Erreurs fournisseur", "#a32c3d"],
];
const feeds = [
  ["vehicle-position", "Positions"],
  ["trip-update", "Prévisions"],
  ["alert", "Alertes"],
];
const number = new Intl.NumberFormat("fr-BE");
const shortDate = date => date.slice(8) + "/" + date.slice(5, 7);

export function dashboard(settings, dates, rows, nonce, delays = {}) {
  const today = dates.at(-1);
  const totals = metrics.map(([metric]) => rows.reduce((sum, row) =>
    sum + (row.date === today && row.metric === metric ? row.total : 0), 0));
  const fields = [
    ["max_calls_per_minute", "Plafond par minute", 1, 600, "Partagé entre les trois flux."],
    ["min_interval_seconds", "Intervalle minimal (s)", 0, 86400, "Temps entre deux appels au fournisseur."],
    ["cache_ttl_seconds", "Cache du direct (s)", 0, 86400, "Positions et prévisions."],
    ["alert_cache_seconds", "Cache des alertes (s)", 0, 86400, "600 secondes par défaut."],
  ];
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Administration · ${APP_NAME}</title>
<style nonce="${nonce}">
:root{color-scheme:light;--ink:#251826;--muted:#645b68;--brand:#852264;--line:#e8dfe7}
*{box-sizing:border-box}body{margin:0;background:#f8f4f7;color:var(--ink);font:15px/1.5 "Inter",system-ui,sans-serif}
header{background:#30152c;color:white;border-bottom:4px solid #e7a3d3}
.wrap{max-width:1160px;margin:auto;padding-inline:clamp(16px,4vw,44px)}
.nav,.section-head,.actions{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.nav{padding-block:16px}.brand{display:flex;align-items:center;gap:12px;font-size:21px;font-weight:800}
.logo{display:block;width:42px;height:42px}
a{color:inherit;text-underline-offset:4px}main{padding-block:32px 56px}
h1,h2,p{margin:0}h1{font-size:clamp(28px,5vw,42px);letter-spacing:-.05em;line-height:1.15}
h2{font-size:20px;letter-spacing:-.025em}.muted,small{color:var(--muted)}.intro p{margin-top:7px}
.badge{border-radius:100px;padding:6px 12px;background:#f1e4ed;color:#61204e;font-weight:650}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-block:20px}
.panel,.stat{background:white;border:1px solid var(--line);border-radius:17px}
.stat{padding:14px 16px;border-top:3px solid #9c2679}.stat strong{display:block;font-size:30px;font-variant-numeric:tabular-nums}
.stat:nth-child(2){border-top-color:#236a60}.stat:nth-child(3){border-top-color:#9a5813}.stat:nth-child(4){border-top-color:#a32c3d}
.layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(270px,340px);gap:16px;align-items:start}
.panel{padding:clamp(14px,3vw,22px);margin-bottom:16px}.section-head{margin-bottom:14px}
button,select,input{font:inherit}select,input[type=number],input[type=password]{border:1px solid #bfb2bd;border-radius:8px;padding:8px 10px;background:#fff;color:var(--ink)}
label,fieldset{min-width:0}fieldset{border:0;border-top:1px solid var(--line);padding:12px 0 0;margin:18px 0}
legend{font-weight:700;padding-right:8px}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.field{display:grid;gap:4px;font-weight:600}.field input{width:100%}small{font-weight:400;font-size:12px}
.check{display:flex;gap:8px;align-items:center;margin-block:8px}input[type=checkbox]{accent-color:var(--brand)}
button{border:0;border-radius:9px;padding:9px 13px;background:var(--brand);color:white;font-weight:650;cursor:pointer}
button:disabled{opacity:.55}output{color:#86253f}:focus-visible{outline:2px solid #852264;outline-offset:3px}
.filters{display:flex;gap:8px;flex-wrap:wrap}.filters label{display:grid;gap:3px;font-size:13px}
.chart{height:210px;display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px;margin-top:18px}
.axis{display:flex;flex-direction:column;justify-content:space-between;font-size:11px;color:var(--muted);text-align:right}
.bars{display:flex;align-items:end;gap:clamp(2px,1vw,8px);border-bottom:1px solid #baabb8;background:repeating-linear-gradient(to top,transparent 0,transparent calc(25% - 1px),#eee7ed calc(25% - 1px),#eee7ed 25%)}
.bar{flex:1;min-width:0;background:var(--series,#9c2679);border-radius:4px 4px 0 0}
.dates{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin:6px 0 0 28px}
.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;white-space:nowrap}
th,td{padding:8px;border-bottom:1px solid var(--line);text-align:right}th:first-child,td:first-child{text-align:left}thead th{font-size:12px;color:var(--muted)}
@media(max-width:820px){.layout{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}
</style></head><body>
<header><div class="wrap nav"><div class="brand">${logo} ${APP_NAME}</div><a href="/admin">Actualiser</a></div></header>
<main class="wrap">
<div class="section-head intro"><div><h1>Administration du relais</h1><p class="muted">Belgian Mobility · Activité du ${shortDate(today)} (UTC)</p></div>
<span class="badge">${settings.enabled ? (settings.api_key ? "Clé configurée" : "Accès public") : "Flux suspendus"}</span></div>
<div class="metrics">${metrics.map(([, label], i) => `<div class="stat"><span>${label}</span><strong>${number.format(totals[i])}</strong></div>`).join("")}</div>
<div class="layout"><div>
<section class="panel"><div class="section-head"><h2>Activité par jour</h2><div class="filters">
<label>Flux<select id="feed"><option value="">Tous les flux</option>${feeds.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
<label>Période<select id="period"><option value="7">7 jours</option><option value="30">30 jours</option></select></label>
<label>Indicateur<select id="metric">${metrics.map(([id, label]) => `<option value="${id}">${label}</option>`).join("")}</select></label>
</div></div><div class="chart" id="chart" aria-hidden="true"><div class="axis"></div><div class="bars"></div></div>
<div class="dates" aria-hidden="true"></div><p id="empty" class="muted" hidden>Aucune activité enregistrée pour cette sélection.</p></section>
<section class="panel"><div class="section-head"><h2>Historique d’utilisation</h2><span class="muted">Dates UTC</span></div>
<div class="table-wrap"><table><thead><tr><th scope="col">Date</th><th scope="col">Appels</th><th scope="col">Cache</th><th scope="col">Limites</th><th scope="col">Erreurs</th></tr></thead><tbody id="history"></tbody></table></div></section>
</div><section class="panel"><h2>Paramètres</h2>
<form method="post" action="/admin/settings">
<label class="check"><input type="checkbox" name="enabled" ${settings.enabled ? "checked" : ""}> Activer les flux TEC</label>
<fieldset><legend>Fréquence et cache</legend><div class="fields">
${fields.map(([id, label, min, max, hint]) => `<label class="field">${label}<input name="${id}" type="number" value="${settings[id]}" min="${min}" max="${max}" required><small>${hint}</small></label>`).join("")}
</div></fieldset>
<fieldset><legend>Historique des retards</legend>
<label class="check"><input type="checkbox" name="collect_delays" ${settings.collect_delays ? "checked" : ""}> Collecter les retards</label>
<small>Demande une clé Belgian Mobility. ${delays.trips ? `${number.format(delays.trips)} courses sur ${delays.days} jour(s) (${delays.first} → ${delays.last}), ${number.format(delays.inMemory ?? 0)} en cours.` : "Aucune course enregistrée."}</small>
<div class="fields"><label class="field">Intervalle (secondes)<input name="delay_collect_seconds" type="number" value="${settings.delay_collect_seconds}" min="60" max="1800" required><small>TEC garde chaque course environ une heure après son dernier arrêt : 5 min suffisent.</small></label>
<label class="field">Conservation (jours)<input name="delay_history_days" type="number" value="${settings.delay_history_days}" min="1" max="${MAX_HISTORY_DAYS}" required><small>Les courses plus anciennes sont effacées ; l’export du lundi garde la suite.</small></label></div>
${delays.lastSnapshot ? `<small>Dernier instantané : ${new Date(delays.lastSnapshot * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC. Export : <code>GET /history/trips</code>, état public : <a href="/history/status">/history/status</a>.</small>` : ""}</fieldset>
<fieldset><legend>Clé Belgian Mobility</legend><label class="field">Nouvelle clé<input name="api_key" type="password" autocomplete="new-password" maxlength="512"><small>Laisse vide pour conserver la clé actuelle. Un nouveau secret BMC_API_KEY remplace la clé saisie ici.</small></label>
<label class="check"><input name="remove_key" type="checkbox"> Retirer la clé</label></fieldset>
<div class="actions"><button>Enregistrer</button><output role="status"></output></div>
</form></section></div></main>
<script nonce="${nonce}">
const dates = ${JSON.stringify(dates)};
const rows = ${JSON.stringify(rows).replaceAll("<", "\\u003c")};
const metrics = ${JSON.stringify(metrics)};
const feed = document.querySelector("#feed");
const period = document.querySelector("#period");
const metric = document.querySelector("#metric");
const format = new Intl.NumberFormat("fr-BE");
const chart = document.querySelector("#chart");
function render() {
  const days = dates.slice(-Number(period.value));
  const summaries = days.map(date => {
    const values = Object.fromEntries(metrics.map(([id]) => [id, 0]));
    for (const row of rows) {
      if (row.date === date && (!feed.value || row.feed === feed.value)) values[row.metric] += row.total;
    }
    return { date, values };
  });
  const peak = Math.max(0, ...summaries.map(item => item.values[metric.value]));
  const scale = Math.max(4, Math.ceil(peak / 4) * 4);
  const axis = chart.querySelector(".axis");
  const bars = chart.querySelector(".bars");
  bars.style.setProperty("--series", metrics.find(([id]) => id === metric.value)[2]);
  axis.replaceChildren(...[4, 3, 2, 1, 0].map(step => {
    const tick = document.createElement("span");
    tick.textContent = format.format(scale * step / 4);
    return tick;
  }));
  bars.replaceChildren(...summaries.map(({ date, values }) => {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.height = (100 * values[metric.value] / scale) + "%";
    bar.title = date + " · " + format.format(values[metric.value]);
    return bar;
  }));
  document.querySelector(".dates").textContent = days[0] + " — " + days.at(-1);
  document.querySelector("#empty").hidden = peak > 0;
  document.querySelector("#history").replaceChildren(...summaries.reverse().map(({ date, values }) => {
    const row = document.createElement("tr");
    for (const value of [date, ...metrics.map(([id]) => format.format(values[id]))]) row.insertCell().textContent = value;
    return row;
  }));
}
for (const control of [feed, period, metric]) control.addEventListener("change", render);
render();
const form = document.querySelector("form");
form.elements.remove_key.addEventListener("change", () => {
  form.elements.api_key.disabled = form.elements.remove_key.checked;
});
form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button");
  const output = form.querySelector("output");
  const changes = { enabled: form.elements.enabled.checked, collect_delays: form.elements.collect_delays.checked };
  for (const field of form.querySelectorAll("input[type=number]")) changes[field.name] = field.valueAsNumber;
  if (form.elements.remove_key.checked) changes.api_key = "";
  else if (form.elements.api_key.value.trim()) changes.api_key = form.elements.api_key.value.trim();
  button.disabled = true;
  output.textContent = "";
  try {
    const response = await fetch("/admin/settings", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Letec-Admin": "1" },
      body: JSON.stringify({ provider: "bmc", changes }),
    });
    if (!response.ok) throw new Error();
    form.elements.api_key.value = "";
    location.reload();
  } catch {
    output.textContent = "Enregistrement impossible.";
    button.disabled = false;
  }
});
</script></body></html>`;
}
