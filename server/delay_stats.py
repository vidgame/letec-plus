"""Delay statistics from the history the relay collects (docs/prevision-retards.md).

Steps: fetch the stored trips from the relay (or a saved NDJSON file), resolve each stop against the static GTFS
(route, direction, planned time, delay), group the delays by stop / day type / half hour, compare several
predictors on the last days, and write a compact file for the app.

    python -m server.delay_stats --relay https://<relais> --gtfs gtfs.zip --evaluate-days 7 --output delays.json

Access to the relay: LETEC_HISTORY_TOKEN, or inside GitHub Actions (permissions: id-token: write) an OIDC token
requested for the audience "letec-relay". --save-history keeps the raw rows, to run again offline with --history.

Not wired to the app yet: signing (schedule_v2.signed_manifest), publication and display are left to do.
"""

import argparse
import csv
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
import io
import json
import lzma
import os
from pathlib import Path
from statistics import median
import time as clock
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen
from zipfile import ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

try:
    TIMEZONE = ZoneInfo("Europe/Brussels")
except ZoneInfoNotFoundError as error:
    # Windows has no system time zone database: Python then needs the tzdata package.
    raise SystemExit("Fuseau Europe/Brussels introuvable, installe-le : pip install tzdata") from error
SLOT_SECONDS = 30 * 60
# Below this many observations a bucket is not published: one bad day would decide the prediction.
MIN_SAMPLES = 8
# And below this many different days. One bus serving 8 stops gives its line 8 observations: on 28 December 2026 most
# of the covered passages were predicted from a single day.
MIN_DAYS = 3
# Weight of the line/direction bucket when blending it with a stop bucket: a stop with SHRINK observations counts
# as much as its line. Few observations at a stop lean on the line, many on the stop itself.
SHRINK = 20
# "En retard" for the share shown to users. Arbitrary: to be decided with real data.
LATE_SECONDS = 3 * 60
# Values beyond this are feed errors rather than delays.
MAX_ABS_DELAY = 2 * 3600
# TEC gives `time` to the second and `delay` rounded to the minute: both agree within a minute when `time` is the
# predicted time. Past this, `time` is taken for the planned time and only `delay` is used.
TIME_DELAY_AGREEMENT = 90
DAY_TYPES = ("semaine", "vacances", "samedi", "dimanche")
OIDC_AUDIENCE = "letec-relay"


@dataclass(frozen=True, slots=True)  # slots: six weeks of history are over 20 million of them
class Observation:
    service_date: date
    route_id: str
    direction_id: str
    stop_id: str
    planned: int  # seconds after the GTFS service day start (may exceed 24 h)
    delay: int | None  # None for a skipped stop
    trip_id: str = ""


@dataclass(frozen=True)
class TripSchedule:
    route_id: str
    direction_id: str
    stops: dict  # stop_sequence -> (stop_id, arrival seconds, departure seconds)


# --- Collected rows -----------------------------------------------------------------------------------------------

def _read(request: Request, attempts: int = 4):
    """Body and headers, with retries on network errors and 5xx answers (the relay restarts on each deploy)."""
    for attempt in range(attempts):
        try:
            with urlopen(request, timeout=120) as response:
                return response.read(), response.headers
        except HTTPError as error:
            if error.code < 500 or attempt == attempts - 1:
                raise
        except URLError:
            if attempt == attempts - 1:
                raise
        clock.sleep(5 * 2 ** attempt)
    raise AssertionError("unreachable")


def github_oidc_token(audience: str = OIDC_AUDIENCE) -> str | None:
    """An OIDC token for this workflow run, when running in GitHub Actions with id-token: write."""
    url = os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL")
    token = os.environ.get("ACTIONS_ID_TOKEN_REQUEST_TOKEN")
    if not url or not token:
        return None
    body, _ = _read(Request(f"{url}&audience={quote(audience)}", headers={"Authorization": f"Bearer {token}"}))
    return json.loads(body)["value"]


def history_credentials():
    """Returns a function giving the Authorization value for each request, or None when there is no credential."""
    static = os.environ.get("LETEC_HISTORY_TOKEN", "")
    if static:
        return lambda: f"Bearer {static}"
    if os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL"):
        # A fresh token per page: GitHub's tokens are short-lived and a full export takes a while.
        return lambda: f"Bearer {github_oidc_token()}"
    return None


def fetch_history(base_url: str, authorization, since: str = "00000000"):
    """Yields the rows stored by the relay, page by page (GET /history/trips)."""
    after = ""
    while True:
        query = f"since={since}" + (f"&after={quote(after)}" if after else "")
        request = Request(f"{base_url.rstrip('/')}/history/trips?{query}",
                          headers={"Authorization": authorization(), "User-Agent": "letec-delay-stats"})
        body, headers = _read(request)
        after = headers.get("X-Letec-Next") or ""
        rows = [json.loads(line) for line in body.decode("utf-8").splitlines() if line.strip()]
        yield from rows
        if not rows or not after:
            return


def read_history(lines):
    return [json.loads(line) for line in lines if line.strip()]


def read_history_file(path: Path):
    opener = lzma.open if path.suffix == ".xz" else open
    with opener(path, "rt", encoding="utf-8") as stream:
        return read_history(stream)


def write_history_file(path: Path, rows):
    opener = lzma.open if path.suffix == ".xz" else open
    with opener(path, "wt", encoding="utf-8") as stream:
        for row in rows:
            stream.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")


def history_start(rows, keep_days: int) -> str:
    """First service date to keep: `keep_days` days up to the most recent row."""
    last = max((row["last_seen"] for row in rows), default=None)
    if last is None:
        return "00000000"
    return (datetime.fromtimestamp(last, timezone.utc).date() - timedelta(days=keep_days)).strftime("%Y%m%d")


def merge_history(saved, fetch, since: str = "00000000", keep_days: int | None = None):
    """Adds the relay's rows to the saved ones, sorted. The relay only keeps two weeks: the weekly file is what
    holds the longer history. `fetch(since)` is asked for the days the saved rows may not have in full: a trip is
    stored after its last stop, so the last two service days before the last export can still change."""
    rows = {(row["service_date"], row["trip_id"]): row for row in saved}
    first = max(since, history_start(rows.values(), 2))
    for row in fetch(first):
        rows[(row["service_date"], row["trip_id"])] = row  # the relay's row is the most recent
    if keep_days:
        since = max(since, history_start(rows.values(), keep_days))
    return [rows[key] for key in sorted(rows) if key[0] >= since]


# --- Static GTFS --------------------------------------------------------------------------------------------------

def gtfs_seconds(value: str) -> int | None:
    if not value:
        return None
    hours, minutes, seconds = (int(part) for part in value.strip().split(":"))
    return hours * 3600 + minutes * 60 + seconds


def _table(archive: ZipFile, name: str):
    with archive.open(name) as stream:
        yield from csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig", newline=""))


def load_schedule(archive: ZipFile, trip_ids: set) -> dict:
    """trip_id -> TripSchedule, for the trips in the history only (stop_times.txt is large)."""
    trips = {}
    for row in _table(archive, "trips.txt"):
        if row["trip_id"] in trip_ids:
            trips[row["trip_id"]] = TripSchedule(row["route_id"], row.get("direction_id") or "", {})
    for row in _table(archive, "stop_times.txt"):
        trip = trips.get(row["trip_id"])
        if trip is not None:
            arrival = gtfs_seconds(row.get("arrival_time", ""))
            departure = gtfs_seconds(row.get("departure_time", ""))
            trip.stops[int(row["stop_sequence"])] = (row["stop_id"], arrival, departure)
    return trips


def load_schedules(archives, trip_ids: set) -> dict:
    """Several GTFS archives, newest first: a trip takes its timetable from the first archive that has it."""
    schedule = {}
    for archive in archives:
        missing = trip_ids - schedule.keys()
        if not missing:
            break
        schedule.update(load_schedule(archive, missing))
    return schedule


def service_day_start(day: date) -> datetime:
    """GTFS times count from noon minus 12 h, which differs from midnight on DST change days.

    The subtraction is done in UTC: on an aware datetime, Python subtracts in wall-clock time and would give local
    midnight again."""
    return datetime.combine(day, time(12), TIMEZONE).astimezone(timezone.utc) - timedelta(hours=12)


def _measured_delay(delay, timestamp, start, planned):
    """The delay of one stop: from the predicted time (to the second) when it agrees with the delay (rounded to the
    minute), else the delay alone; the time alone when no delay is given."""
    from_time = round(timestamp - (start + planned)) if timestamp is not None and planned is not None else None
    if delay is None:
        return from_time
    if from_time is not None and abs(from_time - delay) <= TIME_DELAY_AGREEMENT:
        return from_time
    return delay


def _not_passed(timestamp, skipped, frozen) -> bool:
    """The relay freezes a stop once it is passed. Otherwise the last value is only a forecast: the trip left the feed
    before that stop (the TEC feed emptied or stopped for hours several times in December 2026)."""
    return not frozen and not skipped and timestamp is not None


def resolve(rows, schedule: dict):
    """Turns stored trips into one Observation per stop with a usable value.

    Trips missing from the GTFS (a newer timetable replaced their trip_id) are resolved from the feed alone: route
    and direction come from the realtime trip, the planned time is the predicted time minus the delay.

    Returns (observations, cancelled trips as one Observation at their first stop, report)."""
    observations = []
    report = {"trips": 0, "unknown_trips": 0, "resolved_from_feed": 0, "cancelled_trips": 0, "stops": 0,
              "unmatched_stops": 0, "not_passed": 0, "no_value": 0, "implausible": 0}
    cancelled = []
    for row in rows:
        report["trips"] += 1
        day = datetime.strptime(row["service_date"], "%Y%m%d").date()
        trip = schedule.get(row["trip_id"])
        if trip is None:
            found = _resolve_from_feed(row, day, report)
            if found is None:
                report["unknown_trips"] += 1
                continue
            report["resolved_from_feed"] += 1
            if row["cancelled"]:
                report["cancelled_trips"] += 1
                cancelled.extend(found)
            else:
                observations.extend(found)
            continue
        if row["cancelled"]:
            report["cancelled_trips"] += 1
            first = min(trip.stops) if trip.stops else None
            if first is not None:
                stop_id, arrival, departure = trip.stops[first]
                cancelled.append(Observation(day, trip.route_id, trip.direction_id, stop_id,
                                             departure if departure is not None else arrival or 0, None, row["trip_id"]))
            continue
        start = service_day_start(day).timestamp()
        by_id = {}
        for sequence, (stop_id, _, _) in trip.stops.items():
            by_id.setdefault(stop_id, []).append(sequence)
        for key, stop_id, kind, delay, timestamp, skipped, frozen in json.loads(row["stops"]):
            report["stops"] += 1
            if _not_passed(timestamp, skipped, frozen):
                report["not_passed"] += 1
                continue
            if isinstance(key, int):
                sequence = key
            else:
                # A stop ID alone is ambiguous on a loop: only use it for stops visited once (as the app does).
                sequences = by_id.get(key.removeprefix("id:"), [])
                sequence = sequences[0] if len(sequences) == 1 else None
            planned_stop = trip.stops.get(sequence)
            if planned_stop is None or (stop_id and stop_id != planned_stop[0]):
                report["unmatched_stops"] += 1
                continue
            _, arrival, departure = planned_stop
            planned = (departure if kind == "d" else arrival)
            planned = planned if planned is not None else (arrival if departure is None else departure)
            if skipped:
                observations.append(Observation(day, trip.route_id, trip.direction_id, planned_stop[0], planned, None, row["trip_id"]))
                continue
            delay = _measured_delay(delay, timestamp, start, planned)
            if delay is None or planned is None:
                report["no_value"] += 1
                continue
            if abs(delay) > MAX_ABS_DELAY:
                report["implausible"] += 1
                continue
            observations.append(Observation(day, trip.route_id, trip.direction_id, planned_stop[0], planned, delay, row["trip_id"]))
    return observations, cancelled, report


def _resolve_from_feed(row, day: date, report: dict):
    """Observations of a trip the GTFS does not know, or None when the feed lacks what is needed. A cancelled trip
    gives one observation at its start time (the line buckets only need the route, direction and time)."""
    if not row.get("route_id") or row.get("direction_id") is None:
        return None
    direction = str(row["direction_id"])
    if row["cancelled"]:
        try:
            planned = gtfs_seconds(row.get("start_time") or "")
        except ValueError:
            planned = None
        return None if planned is None else [Observation(day, row["route_id"], direction, "", planned, None, row["trip_id"])]
    start = service_day_start(day).timestamp()
    found = []
    for _key, stop_id, _kind, delay, timestamp, skipped, frozen in json.loads(row["stops"]):
        report["stops"] += 1
        if _not_passed(timestamp, skipped, frozen):
            report["not_passed"] += 1
            continue
        if skipped or not stop_id or delay is None or timestamp is None:
            report["no_value"] += 1
            continue
        if abs(delay) > MAX_ABS_DELAY:
            report["implausible"] += 1
            continue
        found.append(Observation(day, row["route_id"], direction, stop_id, round(timestamp - delay - start), delay,
                                 row["trip_id"]))
    return found or None


# --- Buckets ------------------------------------------------------------------------------------------------------

def load_calendar(path: Path | None) -> dict:
    """{"public_holidays": ["2026-12-25", ...], "school_holidays": [["2026-12-21", "2027-01-03"], ...],
    "valid_until": "2027-08-29"} (server/calendar.json)"""
    if path is None:
        return {"public_holidays": set(), "school_holidays": [], "valid_until": None}
    data = json.loads(path.read_text(encoding="utf-8"))
    return {
        "public_holidays": {date.fromisoformat(day) for day in data.get("public_holidays", [])},
        "school_holidays": [(date.fromisoformat(a), date.fromisoformat(b)) for a, b in data.get("school_holidays", [])],
        "valid_until": date.fromisoformat(data["valid_until"]) if data.get("valid_until") else None,
    }


def calendar_warning(days: list, calendar: dict) -> str | None:
    """Past its last known day, holidays would silently count as ordinary days and spoil the medians."""
    until = calendar.get("valid_until")
    if days and until and days[-1] > until:
        return f"Calendrier à compléter : server/calendar.json s'arrête au {until.isoformat()}."
    return None


def day_type(day: date, calendar: dict) -> str:
    if day.weekday() == 6 or day in calendar["public_holidays"]:
        return "dimanche"
    if day.weekday() == 5:
        return "samedi"
    if any(start <= day <= end for start, end in calendar["school_holidays"]):
        return "vacances"
    return "semaine"


def slot(planned: int) -> int:
    return planned // SLOT_SECONDS


def quantile(values: list, share: float) -> int:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(share * len(ordered)))]


def summarize(delays: list) -> tuple:
    return (len(delays), round(median(delays)), quantile(delays, 0.8),
            round(100 * sum(1 for d in delays if d >= LATE_SECONDS) / len(delays)))


def aggregate(observations, cancelled, calendar: dict, min_samples: int = MIN_SAMPLES, min_days: int = MIN_DAYS) -> dict:
    """Two levels: per stop, and per route/direction as the fallback when a stop has too few observations or days."""
    stops, routes, skipped, trips, cancels = {}, {}, {}, {}, {}
    # Days seen by each bucket, one bit per day: a set per bucket would take far more memory.
    day_bits, stop_days, route_days = {}, {}, {}
    for o in observations:
        kind = day_type(o.service_date, calendar)
        stop_key = (o.route_id, o.direction_id, o.stop_id, kind, slot(o.planned))
        route_key = (o.route_id, o.direction_id, kind, slot(o.planned))
        if o.delay is None:
            skipped[stop_key] = skipped.get(stop_key, 0) + 1
            continue
        stops.setdefault(stop_key, []).append(o.delay)
        routes.setdefault(route_key, []).append(o.delay)
        bit = day_bits.setdefault(o.service_date, 1 << len(day_bits))
        stop_days[stop_key] = stop_days.get(stop_key, 0) | bit
        route_days[route_key] = route_days.get(route_key, 0) | bit
        trips.setdefault(route_key, set()).add((o.service_date, o.trip_id))
    for o in cancelled:
        key = (o.route_id, o.direction_id, day_type(o.service_date, calendar), slot(o.planned))
        cancels[key] = cancels.get(key, 0) + 1
    return {
        "stops": {key: summarize(values) + (skipped.get(key, 0),)
                  for key, values in stops.items() if len(values) >= min_samples and stop_days[key].bit_count() >= min_days},
        "routes": {key: summarize(values) + (round(100 * cancels.get(key, 0) / (len(trips[key]) + cancels.get(key, 0))),)
                   for key, values in routes.items() if len(values) >= min_samples and route_days[key].bit_count() >= min_days},
    }


def _buckets(stats: dict, o: Observation, calendar: dict):
    kind = day_type(o.service_date, calendar)
    return (stats["stops"].get((o.route_id, o.direction_id, o.stop_id, kind, slot(o.planned))),
            stats["routes"].get((o.route_id, o.direction_id, kind, slot(o.planned))))


def blend(stop, route) -> int | None:
    """Median of the stop bucket pulled towards its line bucket, more so when the stop has few observations."""
    if stop and route:
        weight = stop[0] / (stop[0] + SHRINK)
        return round(weight * stop[1] + (1 - weight) * route[1])
    hit = stop or route
    return hit[1] if hit else None


PREDICTORS = {
    "horaire": lambda stop, route: 0,
    "ligne": lambda stop, route: route[1] if route else None,
    "arret": lambda stop, route: (stop or route)[1] if (stop or route) else None,
    "mixte": blend,
}
# What the app would show: the predictor the evaluation is meant to validate.
DEFAULT_PREDICTOR = "mixte"


def predict(stats: dict, o: Observation, calendar: dict, predictor: str = DEFAULT_PREDICTOR) -> int | None:
    return PREDICTORS[predictor](*_buckets(stats, o, calendar))


def _day_types(days: list, calendar: dict) -> dict:
    kinds = [day_type(day, calendar) for day in days]
    return {kind: kinds.count(kind) for kind in DAY_TYPES if kind in kinds}


def evaluate(observations, cancelled, calendar: dict, test_days: int, min_samples: int = MIN_SAMPLES,
             min_days: int = MIN_DAYS) -> dict:
    """Learns on all days but the last `test_days`, then scores every predictor on those, on the same passages: the
    ones for which a stop or line bucket exists (`coverage` of the test passages). Publish only if the chosen
    predictor does clearly better than the timetable alone."""
    days = sorted({o.service_date for o in observations})
    if len(days) <= test_days:
        raise ValueError(f"Pas assez de jours : {len(days)} jour(s) pour {test_days} jour(s) de test")
    split = days[-test_days]
    train = [o for o in observations if o.service_date < split]
    test = [o for o in observations if o.service_date >= split and o.delay is not None]
    stats = aggregate(train, [o for o in cancelled if o.service_date < split], calendar, min_samples, min_days)
    errors = {name: [] for name in PREDICTORS}
    for o in test:
        buckets = _buckets(stats, o, calendar)
        if not any(buckets):
            continue
        for name, predictor in PREDICTORS.items():
            errors[name].append(abs(o.delay - predictor(*buckets)))
    covered = len(errors["horaire"])
    scores = {name: {"mae_s": round(sum(values) / covered), "within_1_min": round(sum(v <= 60 for v in values) / covered, 3),
                     "within_2_min": round(sum(v <= 120 for v in values) / covered, 3)}
              for name, values in errors.items()} if covered else {}
    best = min(scores, key=lambda name: scores[name]["mae_s"]) if scores else None
    return {
        "train_days": len(days) - test_days, "test_days": test_days, "test_observations": len(test),
        "coverage": round(covered / len(test), 3) if test else 0,
        # A type of day never seen in training has no prediction: explains a low coverage (first week of holidays).
        "train_day_types": _day_types(days[:-test_days], calendar), "test_day_types": _day_types(days[-test_days:], calendar),
        "predictors": scores, "best": best,
        # Kept for the first reports: the chosen predictor against the timetable.
        "mae_prediction_s": scores[DEFAULT_PREDICTOR]["mae_s"] if scores else None,
        "mae_timetable_s": scores["horaire"]["mae_s"] if scores else None,
        "within_2_min": scores[DEFAULT_PREDICTOR]["within_2_min"] if scores else None,
    }


def encode(stats: dict, days: list, min_samples: int, min_days: int = MIN_DAYS) -> bytes:
    """Compact JSON for the app. Rows are sorted so that two publications of the same data are identical."""
    payload = {
        "version": 1,
        "first_day": days[0].isoformat() if days else None,
        "last_day": days[-1].isoformat() if days else None,
        "slot_minutes": SLOT_SECONDS // 60,
        "min_samples": min_samples,
        "min_days": min_days,
        "shrink": SHRINK,
        "day_types": DAY_TYPES,
        # [route, direction, stop, day type, slot, n, median s, p80 s, % late, skipped count]
        "stops": sorted(list(key) + list(value) for key, value in stats["stops"].items()),
        # [route, direction, day type, slot, n, median s, p80 s, % late, % trips cancelled]
        "routes": sorted(list(key) + list(value) for key, value in stats["routes"].items()),
    }
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def markdown_report(report: dict, observations: int, days: list, evaluation: dict | None, stats: dict | None,
                    warning: str | None = None) -> str:
    """Summary for the GitHub Actions job page."""
    lines = ["## Prévision des retards", ""]
    if warning:
        lines += [f"> ⚠️ {warning}", ""]
    period = f"{days[0].isoformat()} → {days[-1].isoformat()} ({len(days)} jours)" if days else "aucun jour"
    lines += [f"Historique : {report['trips']} courses, {observations} passages, {period}.", "",
              "| Résolution | |", "| --- | ---: |"]
    lines += [f"| {name} | {value} |" for name, value in report.items()]
    if stats is not None:
        lines += ["", f"Cases publiables : {len(stats['stops'])} par arrêt, {len(stats['routes'])} par ligne."]
    if evaluation:
        lines += ["", f"Évaluation : {evaluation['train_days']} jours d'apprentissage, {evaluation['test_days']} jours de test, "
                      f"{evaluation['test_observations']} passages, couverture {round(100 * evaluation['coverage'])} %.", ""]
        for label, key in (("Apprentissage", "train_day_types"), ("Test", "test_day_types")):
            lines += [f"{label} : " + ", ".join(f"{count} j. {kind}" for kind, count in evaluation[key].items()) + ".", ""]
        if evaluation["predictors"]:
            lines += ["| Prévision | Erreur moyenne | ≤ 1 min | ≤ 2 min |", "| --- | ---: | ---: | ---: |"]
            for name, score in evaluation["predictors"].items():
                marker = " **(meilleure)**" if name == evaluation["best"] else ""
                lines.append(f"| {name}{marker} | {score['mae_s']} s | {round(100 * score['within_1_min'])} % | "
                             f"{round(100 * score['within_2_min'])} % |")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description="Statistiques de retard à partir de l'historique du relais")
    parser.add_argument("--relay", help="Adresse du relais (LETEC_HISTORY_TOKEN, ou jeton OIDC dans GitHub Actions)")
    parser.add_argument("--history", type=Path, action="append", default=[],
                        help="Fichier NDJSON (ou .ndjson.xz) déjà téléchargé ; avec --relay, complété par le relais")
    parser.add_argument("--keep-days", type=int, help="Ne garde que les N derniers jours")
    parser.add_argument("--since", default="00000000", help="Premier jour de service (AAAAMMJJ)")
    parser.add_argument("--save-history", type=Path, help="Enregistre toutes les lignes brutes (.xz pour compresser)")
    parser.add_argument("--gtfs", type=Path, action="append", default=[],
                        help="Archive GTFS statique TEC ; répéter pour plusieurs versions, la plus récente d'abord")
    parser.add_argument("--calendar", type=Path, help="Jours fériés et vacances scolaires (JSON)")
    parser.add_argument("--min-samples", type=int, default=MIN_SAMPLES)
    parser.add_argument("--min-days", type=int, default=MIN_DAYS, help="Jours différents exigés par case")
    parser.add_argument("--evaluate-days", type=int, default=0, help="Teste sur les N derniers jours")
    parser.add_argument("--output", type=Path, help="Fichier de statistiques pour l'app")
    parser.add_argument("--summary", type=Path, help="Rapport Markdown (par exemple $GITHUB_STEP_SUMMARY)")
    args = parser.parse_args()
    if not args.relay and not args.history:
        parser.error("--relay ou --history est nécessaire")

    # Later files win; rows are read one file at a time.
    saved = (row for path in args.history for row in read_history_file(path))
    fetch = lambda since: ()
    if args.relay:
        authorization = history_credentials()
        if authorization is None:
            parser.error("aucun accès : LETEC_HISTORY_TOKEN, ou GitHub Actions avec id-token: write")
        fetch = lambda since: fetch_history(args.relay, authorization, since)
    rows = merge_history(saved, fetch, args.since, args.keep_days)
    if args.save_history:
        write_history_file(args.save_history, rows)
    archives = [ZipFile(path) for path in args.gtfs]
    try:
        schedule = load_schedules(archives, {row["trip_id"] for row in rows})
    finally:
        for archive in archives:
            archive.close()
    observations, cancelled, report = resolve(rows, schedule)
    del rows, schedule  # large, and no longer needed
    calendar = load_calendar(args.calendar)
    days = sorted({o.service_date for o in observations})
    warning = calendar_warning(days, calendar)
    if warning:
        print(f"::warning::{warning}")
    print(json.dumps({"resolution": report, "observations": len(observations)}, ensure_ascii=False))
    evaluation = None
    if args.evaluate_days:
        try:
            evaluation = evaluate(observations, cancelled, calendar, args.evaluate_days, args.min_samples, args.min_days)
            print(json.dumps({"evaluation": evaluation}, ensure_ascii=False))
        except ValueError as error:
            print(f"Évaluation impossible : {error}")
    stats = aggregate(observations, cancelled, calendar, args.min_samples, args.min_days)
    if args.output:
        args.output.write_bytes(encode(stats, days, args.min_samples, args.min_days))
        print(f"{len(stats['stops'])} cases par arrêt, {len(stats['routes'])} par ligne → {args.output}")
    if args.summary:
        with args.summary.open("a", encoding="utf-8") as stream:
            stream.write(markdown_report(report, len(observations), days, evaluation, stats, warning))


if __name__ == "__main__":
    main()
