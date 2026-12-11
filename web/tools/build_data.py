"""Turns the official TEC GTFS archive into small static JSON files for the LETEC+ website.

Nothing runs on a server: GitHub Actions (or any PC) runs this script, and the output is served as plain files.

Layout written under --output (usually web/public/data):

  version.json            {"v": "<content hash>", "published": "YYYY-MM-DD"}: the only file never cached long
  <v>/meta.json           calendar masks and route list
  <v>/stops.json          every served stop, column by column, with the routes that call there
                          (places index into names; y/x are 1e-5 degrees, each one the difference from the previous)
  <v>/r/<route>.json      one file per route: stop patterns and the trips that follow them

All files under <v>/ are immutable: a new timetable gets a new folder, so the browser and the service worker can
keep them forever. Times are minutes after the start of the service day (they can pass 24:00).
"""

import argparse
import csv
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import hashlib
import io
import json
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from zipfile import ZipFile

STATIC_URL = "https://opendata-discovery-gtfs-static.api.production.belgianmobility.io/api/gtfs/feed/tec/static"
MAX_ARCHIVE = 256 * 1024**2
TRIP_PREFIX = "gt:tec:"
STOP_PREFIX = "gs:tec:"


def deltas(values: list[int]) -> list[int]:
    """[a, b, c] -> [a, b - a, c - b]: neighbouring stops are close, so the numbers get short."""
    return [b - a for a, b in zip([0, *values], values)]

def rows(archive: ZipFile, name: str):
    """Yields dicts for each row of a GTFS table (BOM tolerated)."""
    if name not in archive.namelist():
        return
    with archive.open(name) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8-sig", newline="")
        yield from csv.DictReader(text)


def minutes(value: str) -> int | None:
    """GTFS "H:MM:SS" (hours may pass 24) to whole minutes, rounded to the nearest minute."""
    if not value:
        return None
    hours, mins, secs = value.split(":")
    return int(hours) * 60 + int(mins) + (1 if int(secs) >= 30 else 0)


def gtfs_day(value: str) -> date:
    return datetime.strptime(value, "%Y%m%d").date()


def strip(value: str, prefix: str) -> str:
    return value[len(prefix):] if value.startswith(prefix) else value


def natural_key(text: str):
    digits = "".join(c for c in text if c.isdigit())
    return (int(digits) if digits else 10**9, text)


def service_masks(archive: ZipFile):
    """Returns (first day, {service_id: "0101..."}) with one character per day from the first day."""
    active: dict[str, set[date]] = {}
    for row in rows(archive, "calendar.txt"):
        start, end = gtfs_day(row["start_date"]), gtfs_day(row["end_date"])
        weekdays = [row[d] == "1" for d in
                    ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")]
        days = active.setdefault(row["service_id"], set())
        day = start
        while day <= end:
            if weekdays[day.weekday()]:
                days.add(day)
            day += timedelta(days=1)
    for row in rows(archive, "calendar_dates.txt"):
        days = active.setdefault(row["service_id"], set())
        day = gtfs_day(row["date"])
        if row["exception_type"] == "1":
            days.add(day)
        else:
            days.discard(day)
    every = [day for days in active.values() for day in days]
    if not every:
        raise ValueError("Aucun jour de service dans l’archive")
    first, last = min(every), max(every)
    span = (last - first).days + 1
    masks = {}
    for service, days in active.items():
        bits = ["0"] * span
        for day in days:
            bits[(day - first).days] = "1"
        masks[service] = "".join(bits).rstrip("0")
    return first, masks


def build(archive_path: Path, output: Path, published: date) -> str:
    with ZipFile(archive_path) as archive:
        first_day, masks = service_masks(archive)

        routes = {row["route_id"]: row for row in rows(archive, "routes.txt")}
        trips = {}
        for row in rows(archive, "trips.txt"):
            if row["route_id"] in routes and masks.get(row["service_id"]):
                trips[row["trip_id"]] = (row["route_id"], row["service_id"], row.get("trip_headsign", ""),
                                         row.get("direction_id", ""))

        # trip_id -> flat [sequence, stop_id, minute, ...]; flat lists keep 6 million rows within a few hundred MB.
        calls: dict[str, list] = {}
        for row in rows(archive, "stop_times.txt"):
            trip = row["trip_id"]
            if trip not in trips:
                continue
            minute = minutes(row["departure_time"]) if row["departure_time"] else minutes(row["arrival_time"])
            if minute is None:
                continue
            calls.setdefault(trip, []).extend((int(row["stop_sequence"]), row["stop_id"], minute))

        stop_rows, stations = {}, {}
        for row in rows(archive, "stops.txt"):
            if row.get("location_type", "0") in ("", "0"):
                stop_rows[row["stop_id"]] = row
            elif row["location_type"] == "1":
                stations[row["stop_id"]] = row["stop_name"]

    used_stops = sorted({flat[i] for flat in calls.values() for i in range(1, len(flat), 3)} & stop_rows.keys())
    stop_index = {stop: i for i, stop in enumerate(used_stops)}

    route_ids = sorted({trips[t][0] for t in calls},
                       key=lambda r: natural_key(routes[r].get("route_short_name", "")) + (r,))
    route_index = {route: i for i, route in enumerate(route_ids)}
    services = sorted({trips[t][1] for t in calls})
    service_index = {service: i for i, service in enumerate(services)}

    # Patterns: same stops in the same order, same headsign and direction.
    by_route: dict[int, dict[tuple, list]] = {}
    stop_routes: list[set[int]] = [set() for _ in used_stops]
    for trip, flat in calls.items():
        route, service, headsign, direction = trips[trip]
        triples = sorted(zip(flat[0::3], flat[1::3], flat[2::3]))
        triples = [t for t in triples if t[1] in stop_index]
        if len(triples) < 2:
            continue
        stops = tuple(stop_index[stop] for _, stop, _ in triples)
        times = [m for _, _, m in triples]
        gaps = [times[0]] + [max(0, b - a) for a, b in zip(times, times[1:])]
        r = route_index[route]
        key = (stops, headsign, direction)
        by_route.setdefault(r, {}).setdefault(key, []).append(
            [strip(trip, TRIP_PREFIX), service_index[service], *gaps])
        for s in stops:
            stop_routes[s].add(r)

    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output, prefix=".build-") as work:
        work_dir = Path(work)
        (work_dir / "r").mkdir()
        digest = hashlib.sha256()

        def write(relative: str, value):
            data = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            digest.update(relative.encode() + b"\0" + data)
            (work_dir / relative).write_bytes(data)

        for r in range(len(route_ids)):
            patterns = []
            for (stops, headsign, direction), trip_list in sorted(
                    by_route.get(r, {}).items(), key=lambda item: (item[0][2], -len(item[1]), item[0][1])):
                trip_list.sort(key=lambda t: (t[2], t[0]))
                patterns.append({"s": list(stops), "h": headsign, "d": int(direction) if direction else 0,
                                 "t": trip_list})
            write(f"r/{r}.json", {"p": patterns})

        names = sorted({stop_rows[s]["stop_name"] for s in used_stops})
        name_index = {name: i for i, name in enumerate(names)}
        # A place is the parent station (all quays and both directions of a stop); a stop without one is its own place.
        group_keys = [stop_rows[s].get("parent_station") or s for s in used_stops]
        group_list = sorted(set(group_keys))
        group_index = {key: i for i, key in enumerate(group_list)}
        child_name = {}
        for stop, key in zip(used_stops, group_keys):
            child_name.setdefault(key, stop_rows[stop]["stop_name"])
        n = [name_index[stop_rows[s]["stop_name"]] for s in used_stops]
        # Place names are nearly always stop names too: store indexes, adding the few that are not.
        places = []
        for key in group_list:
            place = stations.get(key) or child_name[key]
            if place not in name_index:
                name_index[place] = len(names)
                names.append(place)
            places.append(name_index[place])
        write("stops.json", {
            "id": [strip(s, STOP_PREFIX) for s in used_stops],
            "names": names,
            "n": n,
            "places": places,
            "g": [group_index[key] for key in group_keys],
            "y": deltas([round(float(stop_rows[s]["stop_lat"]) * 1e5) for s in used_stops]),
            "x": deltas([round(float(stop_rows[s]["stop_lon"]) * 1e5) for s in used_stops]),
            "r": [sorted(routes_at) for routes_at in stop_routes],
        })
        write("meta.json", {
            "published": published.isoformat(),
            "day0": first_day.isoformat(),
            "tripPrefix": TRIP_PREFIX,
            "stopPrefix": STOP_PREFIX,
            "services": [masks[s] for s in services],
            "routes": [[routes[r].get("route_short_name", ""), routes[r].get("route_long_name", ""),
                        routes[r].get("route_color", "") or "777777",
                        routes[r].get("route_text_color", "") or "FFFFFF",
                        int(routes[r].get("route_type", "3") or 3), routes[r]["route_id"]] for r in route_ids],
        })

        version = digest.hexdigest()[:12]
        target = output / version
        if not target.exists():
            shutil.move(str(work_dir), str(target))
            work_dir.mkdir()  # TemporaryDirectory expects its folder back
    (output / "version.json").write_text(
        json.dumps({"v": version, "published": published.isoformat()}, separators=(",", ":")), encoding="utf-8")
    for old in output.iterdir():
        if old.is_dir() and old.name != version and not old.name.startswith("."):
            shutil.rmtree(old)
    return version


def download(target: Path) -> date:
    request = Request(STATIC_URL, headers={"Accept": "application/zip", "User-Agent": "letec-plus-web"})
    with urlopen(request, timeout=120) as response, target.open("wb") as out:
        size = 0
        while chunk := response.read(1024**2):
            size += len(chunk)
            if size > MAX_ARCHIVE:
                raise ValueError("Archive GTFS trop volumineuse")
            out.write(chunk)
        modified = response.headers.get("Last-Modified")
    return parsedate_to_datetime(modified).date() if modified else datetime.now(timezone.utc).date()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, required=True, help="Dossier de sortie, ex. web/public/data")
    parser.add_argument("--archive", type=Path, help="Archive GTFS locale. Sans option, télécharge l’archive TEC.")
    parser.add_argument("--published", type=date.fromisoformat, help="Date de publication YYYY-MM-DD")
    args = parser.parse_args()
    if args.archive:
        published = args.published or datetime.fromtimestamp(args.archive.stat().st_mtime, timezone.utc).date()
        version = build(args.archive, args.output, published)
    else:
        with TemporaryDirectory(prefix="letec-web-gtfs-") as work:
            archive = Path(work) / "tec.zip"
            published = args.published or download(archive)
            version = build(archive, args.output, published)
    total = sum(f.stat().st_size for f in (args.output / version).rglob("*") if f.is_file())
    print(f"Données web {version} ({published}) : {total / 1024**2:.1f} Mo", file=sys.stderr)


if __name__ == "__main__":
    main()
