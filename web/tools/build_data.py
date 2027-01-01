"""Turns the official GTFS archives of the networks (TEC, STIB, De Lijn) into small static files for the website.

Nothing runs on a server: GitHub Actions (or any PC) runs this script, and the output is served as plain files.

Layout written under --output (usually web/public/data):

  version.json                 {"format": 2, "v", "published", "networks": [{"id", "name", "published", "index"}]}: a few
                               hundred bytes, the only file asked for again at every visit
  <network>/index-<hash>.json  id prefixes, calendar, list of lines, and the hash of every part
  <network>/<hash>.json        a part: the timetable of one line, or up to 128 stops
  <network>/routes-<hash>.txt  every line in one download ("<hash><tab><part>", one part a line)
  <network>/stops-<hash>.txt   every stop, the same way

Files are named after their content: they never change, and a device only downloads the parts whose hash it does not
have. For a quiet day to cost nothing, the content must not move by itself:

  - stops have permanent numbers, taken from the previous publication (--previous, the live site); new ones get the
    next numbers, and a stop no longer served keeps its number;
  - a part, or the index, of the previous publication is kept as long as it says the same thing from today on: past
    days leave the TEC archive every day, which is no reason to download anything.

Each network is independent: when the archive of one cannot be read, what the site already publishes for it stays
online, and the others are updated all the same.

A part of a line: {"g": [[minutes between stops, …], …], "k": [service or [service, end of trip id, 1 if the id has
no number]], "p": [{"h": headsign, "d": direction, "s": stop numbers, and for its trips "n": number at the start of the
id, "t": minute of departure, "g": index in g, "k": [index in k, how many trips, …], and, when some stops do not allow both, "a": [position in s,
1 no boarding + 2 no alighting, …]}]}; s, n and t are differences from
the previous value. Trips sharing the same service follow each other, soonest first. Times are minutes after the start
of the service day (they can pass 24:00).

A part of stops, by number from "f": "id"; "n" names (0: same as the previous one, "12|end": its first 12 letters, then
this); "g" place (0: this stop starts a place, else how far back the first stop of its place is); "q" names of
places called otherwise than their first stop; "y", "x" 1e-5 degrees, differences from the previous stop; "r" index in
"l", the lists of lines calling there (empty: no longer served). A line is named there without the end of its id that
changes with each edition of its timetable ("edition" in the index, a regular expression): "H1006", for H1006-24316.
"""

import argparse
import csv
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import sys
import time
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen
from zipfile import ZipFile

FORMAT = 2
MAX_ARCHIVE = 256 * 1024**2
MAX_PREVIOUS = 64 * 1024**2
#: Stops per part: few enough for one changed stop to cost little, enough to compress well.
CHUNK = 128
#: Beyond this share of stops no longer served (and a thousand of them), everything is numbered afresh.
MAX_RETIRED = 0.2


@dataclass(frozen=True)
class Network:
    """A public transport network. Adding one here is enough for its files to be published beside the others."""
    id: str
    name: str
    url: str
    trip: str = ""  # prefixes of the GTFS ids, left out of the files
    stop: str = ""
    route: str = ""
    service: str = ""
    edition: str = ""  # end of a route id that changes when its timetable does (regular expression)
    way: str = ""  # end of a route id that only tells the direction: the routes alike but for it are one line
    #: Its services are numbered afresh with each archive: they are named here after the days they run.
    renumbered: bool = False
    #: Its trip ids are too long to be published (the end changes with each archive): route id and trip number instead.
    short_trips: bool = False
    #: Its stops have no stations, or few: those of the same name are one place.
    same_name: bool = False


FEEDS = "https://opendata-discovery-gtfs-static.api.production.belgianmobility.io/api/gtfs/feed"
TEC = Network("tec", "TEC",
              f"{FEEDS}/tec/static",
              trip="gt:tec:", stop="gs:tec:", route="gr:tec:", service="gc:tec:", edition=r"-\d+$")
# The ids of the STIB have no prefix in its archive: these only tell its lines and stops from the others' in the app.
STIB = Network("stib", "STIB", f"{FEEDS}/stibmivb/static",
               trip="gt:stib:", stop="gs:stib:", route="gr:stib:", renumbered=True, same_name=True)
DELIJN = Network("delijn", "De Lijn", f"{FEEDS}/delijn/static",
                 trip="gt:delijn:", stop="gs:delijn:", route="gr:delijn:", service="gc:delijn:",
                 way=r"(?<=\d{4})[01]$", renumbered=True, short_trips=True)
#: In the order of the app's lists; the TEC, which everyone has, stays first.
NETWORKS = [TEC, STIB, DELIJN]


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


def dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]


def undelta(values: list[int]) -> list[int]:
    total, out = 0, []
    for value in values:
        total += value
        out.append(total)
    return out


# ---------- trip ids ----------
def split_trip(trip: str, service: str):
    """"54513482-X" of service "X" -> (54513482, "X"): only the number differs from one trip to the next."""
    match = re.match(r"([1-9]\d{0,14})(.*)", trip, re.S)
    if not match:
        return 0, (service, trip, 1)
    number, tail = int(match[1]), match[2]
    return number, service if tail == "-" + service else (service, tail)


def join_trip(number: int, kind) -> tuple[str, str]:
    """(trip id, service), from an entry of "k"."""
    if isinstance(kind, str):
        return f"{number}-{kind}", kind
    return (kind[1] if len(kind) > 2 else f"{number}{kind[1]}"), kind[0]


# ---------- a line ----------
# In memory, a line is {(stop numbers, headsign, direction, access): [(service, start, trip id, gaps), …]}, access being
# "a" above.
def encode_line(patterns: dict) -> str:
    gaps, gap_index, kinds, kind_index, out = [], {}, [], {}, []
    for (stops, headsign, direction, access), trips in sorted(
            patterns.items(), key=lambda item: (item[0][2], -len(item[1]), item[0][1], item[0][0], item[0][3])):
        coded = []
        for service, start, trip, gap in sorted(trips):
            number, kind = split_trip(trip, service)
            coded.append((service, start, number, kind, gap))
        coded.sort(key=lambda t: (t[0], t[1], t[2], str(t[3])))
        runs, numbers, starts, which = [], [], [], []
        for _, start, number, kind, gap in coded:
            if kind not in kind_index:
                kind_index[kind] = len(kinds)
                kinds.append(kind)
            if gap not in gap_index:
                gap_index[gap] = len(gaps)
                gaps.append(gap)
            k = kind_index[kind]
            if runs and runs[-2] == k:
                runs[-1] += 1
            else:
                runs += [k, 1]
            numbers.append(number)
            starts.append(start)
            which.append(gap_index[gap])
        out.append({"h": headsign, "d": direction, "s": deltas(list(stops)), "k": runs,
                    "n": deltas(numbers), "t": deltas(starts), "g": which, **({"a": access} if access else {})})
    return dumps({"g": gaps, "k": kinds, "p": out})


def decode_line(text: str) -> dict:
    raw, patterns = json.loads(text), {}
    for p in raw["p"]:
        kinds = [k for k, count in zip(p["k"][0::2], p["k"][1::2]) for _ in range(count)]
        trips = []
        for k, number, start, gap in zip(kinds, undelta(p["n"]), undelta(p["t"]), p["g"]):
            trip, service = join_trip(number, raw["k"][k])
            trips.append((service, start, trip, tuple(raw["g"][gap])))
        patterns[(tuple(undelta(p["s"])), p["h"], p["d"], tuple(p.get("a", ())))] = trips
    return patterns


def to_come(patterns: dict, services: dict[str, tuple[int, ...]], renumbered: bool) -> dict:
    """What is left of a line when only these services still run. Renumbered ones are told by their days, whatever
    their name."""
    out = {}
    for key, trips in patterns.items():
        left = sorted((services[s], start, trip.removesuffix("-" + s), gaps) if renumbered else (s, start, trip, gaps)
                      for s, start, trip, gaps in trips if s in services)
        if left:
            out[key] = left
    return out


# ---------- stops ----------
@dataclass
class Stop:
    id: str
    name: str
    y: int
    x: int
    place: int  # number of the first stop of its place
    place_name: str
    routes: tuple[str, ...]


def encode_stops(stops: list[Stop]) -> list[str]:
    """One part per CHUNK numbers; stops[i] is the stop number i."""
    parts = []
    for first in range(0, len(stops), CHUNK):
        ids, names, places, other, lists, list_index, at = [], [], [], [], [], {}, []
        chunk = stops[first:first + CHUNK]
        previous = ""
        for number, stop in enumerate(chunk, first):
            ids.append(stop.id)
            shared = 0
            while shared < min(len(stop.name), len(previous)) and stop.name[shared] == previous[shared]:
                shared += 1
            plain = shared <= 2 and stop.name and not re.match(r"\d+\|", stop.name)
            names.append(0 if stop.name == previous else stop.name if plain else f"{shared}|{stop.name[shared:]}")
            previous = stop.name
            places.append(number - stop.place)
            if stop.place == number and stop.place_name != stop.name:
                other.append([number - first, stop.place_name])
            if stop.routes not in list_index:
                list_index[stop.routes] = len(lists)
                lists.append(stop.routes)
            at.append(list_index[stop.routes])
        parts.append(dumps({"f": first, "id": ids, "n": names, "g": places, "q": other, "y": deltas([s.y for s in chunk]),
                            "x": deltas([s.x for s in chunk]), "r": at, "l": lists}))
    return parts


def decode_stops(texts: list[str]) -> list[Stop]:
    out: list[Stop] = []
    for text in texts:
        raw, name = json.loads(text), ""
        others = dict((i, n) for i, n in raw["q"])
        for i, (y, x) in enumerate(zip(undelta(raw["y"]), undelta(raw["x"]))):
            coded = raw["n"][i]
            if coded != 0:
                match = re.match(r"(\d+)\|(.*)", coded, re.S)
                name = name[:int(match[1])] + match[2] if match else coded
            number = raw["f"] + i
            place = number - raw["g"][i]
            place_name = others.get(i, name) if place == number else out[place].place_name
            out.append(Stop(raw["id"][i], name, y, x, place, place_name, tuple(raw["l"][raw["r"][i]])))
    return out


# ---------- the previous publication ----------
class Previous:
    """What the site publishes now: its files, by name under data/ (a folder or an address)."""

    def __init__(self, base: str):
        self.base = base

    def read(self, name: str) -> str:
        if not re.match(r"https?://", self.base):
            return (Path(self.base) / name).read_text(encoding="utf-8")
        request = Request(self.base.rstrip("/") + "/" + name, headers={"User-Agent": "halte-build"})
        for wait in (5, 20, None):
            try:
                with urlopen(request, timeout=60) as response:
                    data = response.read(MAX_PREVIOUS + 1)
                break
            except OSError:  # HTTPError included
                if wait is None:
                    raise
                time.sleep(wait)
        if len(data) > MAX_PREVIOUS:
            raise ValueError(f"{name} : trop volumineux")
        return data.decode("utf-8")

    def entry(self, name: str) -> dict | None:
        """What version.json says of a network, or None when it was not published in this format."""
        version = json.loads(self.read("version.json"))
        if version.get("format") != FORMAT:
            return None
        return next((n for n in version.get("networks", []) if n["id"] == name), None)

    def network(self, name: str):
        """(index text, {hash: part}) of a network, or None when it was not published in this format."""
        entry = self.entry(name)
        if not entry:
            return None
        text = self.read(f"{name}/index-{entry['index']}.json")
        if digest(text) != entry["index"]:
            raise ValueError("index : contenu inattendu")
        index, parts = json.loads(text), {}
        for kind in ("routes", "stops"):
            for line in self.read(f"{name}/{kind}-{index['bundles'][kind]}.txt").split("\n"):
                key, part = line.split("\t", 1)
                if digest(part) != key:
                    raise ValueError(f"{kind} : contenu inattendu")
                parts[key] = part
        return text, parts


def running(day0: str, services: dict[str, str], today: date) -> dict[str, tuple[int, ...]]:
    """The days each service still runs, from today on; those that no longer run are left out."""
    first, out = date.fromisoformat(day0).toordinal(), {}
    for service, days in services.items():
        left = tuple(first + i for i, c in enumerate(days) if c == "1" and first + i >= today.toordinal())
        if left:
            out[service] = left
    return out


def day_mask(day0: date, days: tuple[int, ...]) -> str:
    """The contrary of running(): "0101..." from day0."""
    on = {day - day0.toordinal() for day in days}
    return "".join("1" if i in on else "0" for i in range(max(on) + 1))


def rename_services(patterns: dict, names: dict[str, str]) -> dict:
    """A line under the new names of its services, without the trips of those left out."""
    out = {}
    for key, trips in patterns.items():
        left = [(names[s], start, f"{trip.removesuffix('-' + s)}-{names[s]}" if trip.endswith("-" + s) else trip, gaps)
                for s, start, trip, gaps in trips if s in names]
        if left:
            out[key] = left
    return out


def service_names(masks: dict[str, str], day0: date, today: date, old: dict[str, tuple[int, ...]]) -> dict[str, str]:
    """{service of the archive: name here} for a network that renumbers its services: those running the same days from
    today on are one, under the name a published one with these days already has."""
    known: dict[tuple[int, ...], str] = {}
    for name, days in sorted(old.items()):
        known.setdefault(days, name)
    return {service: known.get(days) or digest(dumps(days))[:8]
            for service, days in running(day0.isoformat(), masks, today).items()}


# ---------- a network ----------
def read_network(network: Network, archive_path: Path):
    """(first day, service masks, routes, {route: {(stop ids, headsign, direction, access): trips}}, stops, stations)"""
    with ZipFile(archive_path) as archive:
        first_day, masks = service_masks(archive)
        masks = {strip(s, network.service): days for s, days in masks.items()}
        routes = {row["route_id"]: row for row in rows(archive, "routes.txt")}
        trips = {}
        for row in rows(archive, "trips.txt"):
            service = strip(row["service_id"], network.service)
            if row["route_id"] in routes and masks.get(service):
                short = row["trip_id"]
                if network.short_trips:
                    # "gr:delijn:30441", trip 116 -> "3044100116-<service>": once per line, service and number.
                    short = f"{strip(row['route_id'], network.route)}{int(row['trip_short_name']):05d}-{service}"
                trips[row["trip_id"]] = (row["route_id"], service, row.get("trip_headsign") or "",
                                         row.get("direction_id"), strip(short, network.trip))

        # trip_id -> flat [sequence, stop_id, minute, access, ...]; flat lists keep millions of rows (TEC 6, De Lijn 13) within 2 GB.
        calls: dict[str, list] = {}
        for row in rows(archive, "stop_times.txt"):
            trip = row["trip_id"]
            if trip not in trips:
                continue
            minute = minutes(row["departure_time"]) if row["departure_time"] else minutes(row["arrival_time"])
            if minute is None:
                continue
            calls.setdefault(trip, []).extend((
                int(row["stop_sequence"]), sys.intern(row["stop_id"]), minute,
                (row.get("pickup_type") == "1") + 2 * (row.get("drop_off_type") == "1")))

        stop_rows, stations = {}, {}
        for row in rows(archive, "stops.txt"):
            if (row.get("location_type") or "0") == "0":
                stop_rows[row["stop_id"]] = row
            elif row["location_type"] == "1":
                stations[row["stop_id"]] = row["stop_name"]

    # Patterns: same stops in the same order, where the same things are allowed, same headsign and direction.
    lines: dict[str, dict[tuple, list]] = {}
    line_of = {route: re.sub(network.way, "", route) if network.way else route for route in routes}
    for route in sorted(routes):  # a line in two routes, one per direction, has the names and colours of the first
        routes.setdefault(line_of[route], routes[route])
    for trip, flat in calls.items():
        route, service, headsign, direction, short = trips[trip]
        stops = [c for c in sorted(zip(flat[0::4], flat[1::4], flat[2::4], flat[3::4])) if c[1] in stop_rows]
        if len(stops) < 2:
            continue
        times = [m for _, _, m, _ in stops]
        access = []
        for i, (_, _, _, flags) in enumerate(stops):
            # Nobody gets off at the first stop nor on at the last one anyway.
            flags &= 1 if i == 0 else 2 if i == len(stops) - 1 else 3
            if flags:
                access += [i, flags]
        key = (tuple(stop for _, stop, _, _ in stops), headsign, int(direction) if direction else 0, tuple(access))
        lines.setdefault(line_of[route], {}).setdefault(key, []).append(
            (service, times[0], short, tuple(max(0, b - a) for a, b in zip(times, times[1:]))))
    return first_day, masks, routes, lines, stop_rows, stations


def build_network(network: Network, archive_path: Path, published: date, previous: Previous | None) -> dict[str, str]:
    """{file name: content}, the index first."""
    first_day, masks, routes, lines, stop_rows, stations = read_network(network, archive_path)
    before = previous.network(network.id) if previous else None
    old_index, old_parts = (json.loads(before[0]), before[1]) if before else (None, {})
    old_stops = decode_stops([old_parts[key] for key in old_index["stops"]]) if old_index else []
    days_left = running(first_day.isoformat(), masks, published)
    if not days_left:
        raise ValueError(f"{network.name} : aucun service à partir du {published}")
    old_days = running(old_index["day0"], old_index["services"], published) if old_index else {}
    if network.renumbered:
        names = service_names(masks, first_day, published, old_days)
        lines = {route: renamed for route, patterns in lines.items() if (renamed := rename_services(patterns, names))}
        days_left = {name: days_left[service] for service, name in names.items()}
    route_ids = sorted(lines, key=lambda r: natural_key(routes[r].get("route_short_name") or "") + (r,))

    # Permanent numbers. The first time, they follow the lines, both sides of the road together: along a line they are
    # close to each other, and so are the names and the coordinates of neighbours, which makes every file smaller.
    used = {stop for patterns in lines.values() for stops, *_ in patterns for stop in stops}
    short = {stop: strip(stop, network.stop) for stop in used}
    if old_stops and sum(s.id not in set(short.values()) for s in old_stops) > max(1000, MAX_RETIRED * len(old_stops)):
        old_stops = []
    numbers = {stop.id: i for i, stop in enumerate(old_stops)}
    place_of = {stop: stop_rows[stop].get("parent_station") or stop for stop in used}
    if network.same_name:
        named: dict[str, str] = {}
        for stop in sorted(used, key=lambda s: (not stop_rows[s].get("parent_station"), s)):  # stations first
            named.setdefault(stop_rows[stop]["stop_name"], place_of[stop])
        place_of = {stop: place_of[stop] if stop_rows[stop].get("parent_station") else named[stop_rows[stop]["stop_name"]]
                    for stop in used}
    quays: dict[str, list[str]] = {}
    for stop in sorted(used):
        quays.setdefault(place_of[stop], []).append(stop)
    for route in route_ids:
        for (stops, *_), _ in sorted(lines[route].items(), key=lambda item: (-len(item[1]), item[0])):
            for stop in stops:
                if short[stop] not in numbers:
                    for quay in quays[place_of[stop]]:
                        numbers.setdefault(short[quay], len(numbers))

    calling: dict[str, set[str]] = {}
    for route in route_ids:
        for stops, *_ in lines[route]:
            for stop in stops:
                calling.setdefault(stop, set()).add(re.sub(network.edition, "", strip(route, network.route)))
    stops: list[Stop | None] = [None] * len(numbers)
    for stop in old_stops:  # no longer served, unless written over just below
        stops[numbers[stop.id]] = Stop(stop.id, stop.name, stop.y, stop.x, numbers[stop.id], stop.name, ())
    for place, members in quays.items():
        first = min(numbers[short[stop]] for stop in members)
        name = stations.get(place) or next(stop_rows[s]["stop_name"] for s in members if numbers[short[s]] == first)
        for stop in members:
            row = stop_rows[stop]
            stops[numbers[short[stop]]] = Stop(
                short[stop], row["stop_name"], round(float(row["stop_lat"]) * 1e5), round(float(row["stop_lon"]) * 1e5),
                first, name, tuple(sorted(calling[stop])))
    stop_parts = encode_stops(stops)

    # A line that says the same as the published one, from today on, keeps its file.
    old_hash = {r[5]: r[6] for r in old_index["routes"]} if old_index and old_stops else {}
    route_rows, route_parts = [], []
    for route in route_ids:
        line = {(tuple(numbers[short[s]] for s in key[0]), *key[1:]): trips for key, trips in lines[route].items()}
        row, name = routes[route], strip(route, network.route)
        text, old = encode_line(line), old_parts.get(old_hash.get(name, ""))
        if old and old != text:
            left = old_days if network.renumbered else days_left
            if to_come(decode_line(old), left, network.renumbered) == to_come(line, days_left, network.renumbered):
                text = old
        route_parts.append(text)
        route_rows.append([row.get("route_short_name") or "", row.get("route_long_name") or "",
                           row.get("route_color") or "777777", row.get("route_text_color") or "FFFFFF",
                           int(row.get("route_type") or 3), name, digest(text)])

    files: dict[str, str] = {}
    bundles = {}
    for kind, parts in (("routes", route_parts), ("stops", stop_parts)):
        bundle = "\n".join(f"{digest(part)}\t{part}" for part in dict.fromkeys(parts))
        bundles[kind] = digest(bundle)
        files[f"{kind}-{bundles[kind]}.txt"] = bundle
        files.update((f"{digest(part)}.json", part) for part in parts)
    if network.renumbered:
        # The services these files name: the new ones, and those of the lines kept as they were.
        every = {**old_days, **days_left}
        named_here = {k if isinstance(k, str) else k[0] for part in route_parts for k in json.loads(part)["k"]}
        days_left = {service: every[service] for service in sorted(named_here) if service in every}
        calendar = {service: day_mask(first_day, days) for service, days in days_left.items()}
    else:
        # Services only the kept files still name need no calendar: they no longer run.
        calendar = {service: days for service, days in sorted(masks.items()) if days}
    index = {"trip": network.trip, "stop": network.stop, "route": network.route, "edition": network.edition, "day0": first_day.isoformat(),
             "services": calendar, "routes": route_rows, "stops": [digest(p) for p in stop_parts], "bundles": bundles}
    text = dumps(index)
    if old_index and old_days == days_left and all(
            old_index[key] == index[key] for key in index if key not in ("day0", "services")):
        text = before[0]
    return {f"index-{digest(text)}.json": text, **files}


def published_files(network: Network, previous: Previous) -> dict[str, str] | None:
    """The files of a network as the site publishes them now, the index first; None when it does not have it."""
    before = previous.network(network.id)
    if not before:
        return None
    text, parts = before
    index, files = json.loads(text), {f"index-{digest(before[0])}.json": before[0]}
    for kind, keys in (("routes", [r[6] for r in index["routes"]]), ("stops", index["stops"])):
        files[f"{kind}-{index['bundles'][kind]}.txt"] = "\n".join(f"{key}\t{parts[key]}" for key in dict.fromkeys(keys))
        files.update((f"{key}.json", parts[key]) for key in keys)
    return files


def build(archives: dict[Network, tuple[Path, date] | Exception], output: Path, previous: Previous | None = None,
          failed: list[str] | None = None) -> str:
    """Writes the files of these networks (archive, publication day) and returns the version.

    A network whose archive could not be downloaded (an exception in its place) or read keeps its published files, and
    its id goes to `failed`. Without a previous publication to take them from, nothing is written: a network must not
    vanish from the site because of a bad night."""
    entries, written = [], {}
    for network, source in archives.items():
        try:
            if isinstance(source, Exception):
                raise source
            archive, published = source
            files, day = build_network(network, archive, published, previous), published.isoformat()
        except Exception as error:
            if previous is None or failed is None:
                raise
            failed.append(network.id)
            files = published_files(network, previous)
            # Shown as a warning by GitHub Actions.
            print(f"::warning::{network.name} : horaires non mis à jour ({error}), "
                  f"{'les précédents restent en ligne' if files else 'réseau pas encore publié'}", file=sys.stderr)
            if not files:
                continue
            day = previous.entry(network.id)["published"]
        written[network.id] = files
        entries.append({"id": network.id, "name": network.name, "published": day,
                        "index": next(iter(files))[len("index-"):-len(".json")]})
    version = digest(dumps([[e["id"], e["index"]] for e in entries]))
    output.mkdir(parents=True, exist_ok=True)
    for old in output.iterdir():
        if old.is_dir():
            shutil.rmtree(old)
    for name, files in written.items():
        (output / name).mkdir()
        for file, text in files.items():
            (output / name / file).write_bytes(text.encode("utf-8"))
    (output / "version.json").write_bytes(dumps({
        "format": FORMAT, "v": version, "published": max(e["published"] for e in entries), "networks": entries}).encode())
    return version


def download(url: str, target: Path) -> date:
    """Downloads an archive, trying again a little later when the connection fails; returns its publication day."""
    for wait in (10, 60, None):
        try:
            return download_once(url, target)
        except OSError:  # HTTPError included
            if wait is None:
                raise
            time.sleep(wait)


def download_once(url: str, target: Path) -> date:
    request = Request(url, headers={"Accept": "application/zip", "User-Agent": "letec-plus-web"})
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
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--archive", action="append", default=[], metavar="RÉSEAU=FICHIER",
                        help="Archive GTFS déjà téléchargée (par défaut : celle du réseau, en ligne)")
    parser.add_argument("--published", type=date.fromisoformat, help="Date de publication YYYY-MM-DD")
    parser.add_argument("--previous", action="append", default=[], metavar="DOSSIER_OU_ADRESSE",
                        help="Données déjà publiées : seul ce qui a changé change de nom. Répétée : la première lisible sert")
    args = parser.parse_args()
    given = dict(value.split("=", 1) for value in args.archive)
    previous = None
    for base in args.previous:
        try:
            candidate = Previous(base)
            known = [network.id for network in NETWORKS if candidate.network(network.id)]
        except Exception as error:  # the site is down or damaged: new timetables matter more than small downloads
            # Shown as a warning by GitHub Actions.
            print(f"::warning::Publication précédente illisible à {base} ({error})", file=sys.stderr)
            continue
        if known:
            previous = candidate
            print(f"Publication précédente : {base} ({', '.join(known)})", file=sys.stderr)
            break
    if args.previous and not previous:
        print("Aucune publication précédente dans ce format : tout sera à télécharger", file=sys.stderr)
    failed: list[str] = []
    with TemporaryDirectory() as work:
        archives: dict[Network, tuple[Path, date] | Exception] = {}
        for network in NETWORKS:
            if network.id in given:
                archive = Path(given[network.id])
                published = datetime.fromtimestamp(archive.stat().st_mtime, timezone.utc).date()
            else:
                archive = Path(work) / f"{network.id}.zip"
                try:
                    published = download(network.url, archive)
                except Exception as error:
                    archives[network] = error
                    continue
            archives[network] = (archive, args.published or published)
        version = build(archives, args.output, previous, failed)
    for entry in json.loads((args.output / "version.json").read_text(encoding="utf-8"))["networks"]:
        total = sum(f.stat().st_size for f in (args.output / entry["id"]).glob("*.txt"))
        print(f"{entry['name']} ({entry['published']}) : {total / 1024**2:.1f} Mo", file=sys.stderr)
    print(f"Données web {version}", file=sys.stderr)
    # The workflow publishes what there is, then fails when a network was left behind, for GitHub to tell.
    if outputs := os.environ.get("GITHUB_OUTPUT"):
        with open(outputs, "a", encoding="utf-8") as out:
            out.write(f"failed={' '.join(failed)}\n")


if __name__ == "__main__":
    main()
