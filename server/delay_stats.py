"""Delay statistics from the history the relay collects (docs/prevision-retards.md).

Steps: fetch the stored trips from the relay (or a saved NDJSON file), resolve each stop against the static GTFS
(route, direction, planned time, delay), group the delays by stop / day type / half hour, check the result on
the last days, and write a compact file for the app.

    python -m server.delay_stats --relay https://<relais> --gtfs gtfs.zip --evaluate-days 7 --output delays.json
    (token in LETEC_HISTORY_TOKEN; --save-history keeps the raw rows to run again offline with --history)

Not wired to the publication yet: signing (schedule_v2.signed_manifest) and the app side are left to do.
"""

import argparse
import csv
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
import io
import json
import os
from pathlib import Path
from statistics import median
from urllib.request import Request, urlopen
from zipfile import ZipFile
from zoneinfo import ZoneInfo

TIMEZONE = ZoneInfo("Europe/Brussels")
SLOT_SECONDS = 30 * 60
# Below this many observations a bucket is not published: one bad day would decide the prediction.
MIN_SAMPLES = 8
# "En retard" for the share shown to users. Arbitrary: to be decided with real data.
LATE_SECONDS = 3 * 60
# Values beyond this are feed errors rather than delays.
MAX_ABS_DELAY = 2 * 3600
DAY_TYPES = ("semaine", "vacances", "samedi", "dimanche")


@dataclass(frozen=True)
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

def fetch_history(base_url: str, token: str, since: str = "00000000"):
    """Yields the rows stored by the relay, page by page (GET /history/trips)."""
    after = ""
    while True:
        query = f"since={since}" + (f"&after={after}" if after else "")
        request = Request(f"{base_url.rstrip('/')}/history/trips?{query}",
                          headers={"Authorization": f"Bearer {token}", "User-Agent": "letec-delay-stats"})
        with urlopen(request, timeout=60) as response:
            body = response.read().decode("utf-8")
            after = response.headers.get("X-Letec-Next") or ""
        rows = [json.loads(line) for line in body.splitlines() if line.strip()]
        yield from rows
        if not rows or not after:
            return


def read_history(lines):
    return [json.loads(line) for line in lines if line.strip()]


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


def service_day_start(day: date) -> datetime:
    """GTFS times count from noon minus 12 h, which differs from midnight on DST change days."""
    return datetime.combine(day, time(12), TIMEZONE) - timedelta(hours=12)


def resolve(rows, schedule: dict):
    """Turns stored trips into one Observation per stop with a usable value.

    Returns (observations, cancelled trips as one Observation at their first stop, report)."""
    observations = []
    report = {"trips": 0, "unknown_trips": 0, "cancelled_trips": 0, "stops": 0, "unmatched_stops": 0,
              "no_value": 0, "implausible": 0}
    cancelled = []
    for row in rows:
        report["trips"] += 1
        trip = schedule.get(row["trip_id"])
        if trip is None:
            report["unknown_trips"] += 1
            continue
        day = datetime.strptime(row["service_date"], "%Y%m%d").date()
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
        for key, stop_id, kind, delay, timestamp, skipped, _frozen in json.loads(row["stops"]):
            report["stops"] += 1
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
            # Same rule as the app (TecTrip.kt): a signed delay wins, else the time against the planned time.
            if delay is None and timestamp is not None and planned is not None:
                delay = round(timestamp - (start + planned))
            if delay is None or planned is None:
                report["no_value"] += 1
                continue
            if abs(delay) > MAX_ABS_DELAY:
                report["implausible"] += 1
                continue
            observations.append(Observation(day, trip.route_id, trip.direction_id, planned_stop[0], planned, delay, row["trip_id"]))
    return observations, cancelled, report


# --- Buckets ------------------------------------------------------------------------------------------------------

def load_calendar(path: Path | None) -> dict:
    """{"public_holidays": ["2026-12-25", ...], "school_holidays": [["2026-12-21", "2027-01-03"], ...]}"""
    if path is None:
        return {"public_holidays": set(), "school_holidays": []}
    data = json.loads(path.read_text(encoding="utf-8"))
    return {
        "public_holidays": {date.fromisoformat(day) for day in data.get("public_holidays", [])},
        "school_holidays": [(date.fromisoformat(a), date.fromisoformat(b)) for a, b in data.get("school_holidays", [])],
    }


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


def aggregate(observations, cancelled, calendar: dict, min_samples: int = MIN_SAMPLES) -> dict:
    """Two levels: per stop, and per route/direction as the fallback when a stop has too few observations."""
    stops, routes, skipped, trips, cancels = {}, {}, {}, {}, {}
    for o in observations:
        kind = day_type(o.service_date, calendar)
        stop_key = (o.route_id, o.direction_id, o.stop_id, kind, slot(o.planned))
        route_key = (o.route_id, o.direction_id, kind, slot(o.planned))
        if o.delay is None:
            skipped[stop_key] = skipped.get(stop_key, 0) + 1
            continue
        stops.setdefault(stop_key, []).append(o.delay)
        routes.setdefault(route_key, []).append(o.delay)
        trips.setdefault(route_key, set()).add((o.service_date, o.trip_id))
    for o in cancelled:
        key = (o.route_id, o.direction_id, day_type(o.service_date, calendar), slot(o.planned))
        cancels[key] = cancels.get(key, 0) + 1
    return {
        "stops": {key: summarize(values) + (skipped.get(key, 0),)
                  for key, values in stops.items() if len(values) >= min_samples},
        "routes": {key: summarize(values) + (round(100 * cancels.get(key, 0) / (len(trips[key]) + cancels.get(key, 0))),)
                   for key, values in routes.items() if len(values) >= min_samples},
    }


def predict(stats: dict, o: Observation, calendar: dict) -> int | None:
    kind = day_type(o.service_date, calendar)
    hit = stats["stops"].get((o.route_id, o.direction_id, o.stop_id, kind, slot(o.planned)))
    hit = hit or stats["routes"].get((o.route_id, o.direction_id, kind, slot(o.planned)))
    return hit[1] if hit else None


def evaluate(observations, cancelled, calendar: dict, test_days: int, min_samples: int = MIN_SAMPLES) -> dict:
    """Learns on all days but the last `test_days`, then compares on those: the median prediction against the
    timetable alone (delay 0). Publish only if the prediction does clearly better."""
    days = sorted({o.service_date for o in observations})
    if len(days) <= test_days:
        raise ValueError(f"Pas assez de jours : {len(days)} jour(s) pour {test_days} jour(s) de test")
    split = days[-test_days]
    train = [o for o in observations if o.service_date < split]
    test = [o for o in observations if o.service_date >= split and o.delay is not None]
    stats = aggregate(train, [o for o in cancelled if o.service_date < split], calendar, min_samples)
    covered, model_error, timetable_error, close = 0, 0, 0, 0
    for o in test:
        guess = predict(stats, o, calendar)
        if guess is None:
            continue
        covered += 1
        model_error += abs(o.delay - guess)
        timetable_error += abs(o.delay)
        close += abs(o.delay - guess) <= 120
    return {
        "train_days": len(days) - test_days, "test_days": test_days, "test_observations": len(test),
        "coverage": round(covered / len(test), 3) if test else 0,
        "mae_prediction_s": round(model_error / covered) if covered else None,
        "mae_timetable_s": round(timetable_error / covered) if covered else None,
        "within_2_min": round(close / covered, 3) if covered else None,
    }


def encode(stats: dict, days: list, min_samples: int) -> bytes:
    """Compact JSON for the app. Rows are sorted so that two publications of the same data are identical."""
    payload = {
        "version": 1,
        "first_day": days[0].isoformat() if days else None,
        "last_day": days[-1].isoformat() if days else None,
        "slot_minutes": SLOT_SECONDS // 60,
        "min_samples": min_samples,
        "day_types": DAY_TYPES,
        # [route, direction, stop, day type, slot, n, median s, p80 s, % late, skipped count]
        "stops": sorted(list(key) + list(value) for key, value in stats["stops"].items()),
        # [route, direction, day type, slot, n, median s, p80 s, % late, % trips cancelled]
        "routes": sorted(list(key) + list(value) for key, value in stats["routes"].items()),
    }
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description="Statistiques de retard à partir de l'historique du relais")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--relay", help="Adresse du relais (jeton dans LETEC_HISTORY_TOKEN)")
    source.add_argument("--history", type=Path, help="Fichier NDJSON déjà téléchargé")
    parser.add_argument("--since", default="00000000", help="Premier jour de service (AAAAMMJJ)")
    parser.add_argument("--save-history", type=Path, help="Enregistre les lignes brutes du relais")
    parser.add_argument("--gtfs", type=Path, required=True, help="Archive GTFS statique TEC")
    parser.add_argument("--calendar", type=Path, help="Jours fériés et vacances scolaires (JSON)")
    parser.add_argument("--min-samples", type=int, default=MIN_SAMPLES)
    parser.add_argument("--evaluate-days", type=int, default=0, help="Teste sur les N derniers jours")
    parser.add_argument("--output", type=Path, help="Fichier de statistiques pour l'app")
    args = parser.parse_args()

    if args.relay:
        token = os.environ.get("LETEC_HISTORY_TOKEN", "")
        if not token:
            parser.error("jeton absent : LETEC_HISTORY_TOKEN")
        rows = list(fetch_history(args.relay, token, args.since))
        if args.save_history:
            args.save_history.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    else:
        rows = read_history(args.history.read_text(encoding="utf-8").splitlines())
    with ZipFile(args.gtfs) as archive:
        schedule = load_schedule(archive, {row["trip_id"] for row in rows})
    observations, cancelled, report = resolve(rows, schedule)
    calendar = load_calendar(args.calendar)
    print(json.dumps({"resolution": report, "observations": len(observations)}, ensure_ascii=False))
    if args.evaluate_days:
        print(json.dumps({"evaluation": evaluate(observations, cancelled, calendar, args.evaluate_days, args.min_samples)},
                         ensure_ascii=False))
    if args.output:
        stats = aggregate(observations, cancelled, calendar, args.min_samples)
        days = sorted({o.service_date for o in observations})
        args.output.write_bytes(encode(stats, days, args.min_samples))
        print(f"{len(stats['stops'])} cases par arrêt, {len(stats['routes'])} par ligne → {args.output}")


if __name__ == "__main__":
    main()
