"""Writes a small, made-up TEC-like network for the end-to-end tests (e2e/), then converts it like the real one.

The official TEC archive is about 90 MB and changes every day: the browser tests need something small and stable.
Three lines around Charleroi, every day from 1 December 2026 to 31 January 2027:

  1   GOSSELIES Place → JUMET Hôtel de Ville → CHARLEROI Ville Haute → CHARLEROI Gare du Sud (quai 1), and back
  52  CHARLEROI Gare du Sud (quai 2) → MARCINELLE Église → COUILLET Bas, and back
  M1  CHARLEROI Gare du Sud (quai M) → CHARLEROI Ville Haute → GILLY Sart-Culpart, and back (metro)

Weekdays: line 1 every 15 min, line 52 every 20 min, M1 every 10 min, from 05:00 to 23:50.
One short trip of line 52, weekdays at 12:05, stops at MARCINELLE Église ("52-0-1205-W").
Weekends: every 30 min. Trip ids are "<line>-<direction>-<HHMM>-<W|E>", e.g. "1-0-1000-W".

Two more networks, tiny, listed in version-networks.json only: the browser tests see the TEC alone unless they ask for
these (e2e/networks.spec.ts). Every day, every 15 min from 05:00:

  STIB 71           FLAGEY (0010F) → DELTA (20), ids "<HHMM>-S"
  De Lijn 1 (2001)  Gent Sint-Pietersstation (101) → Korenmarkt (102), ids "<minutes since midnight>-<service>"

Usage: python3 tools/fixture_gtfs.py --output dist/data   (or public/data for `npm run dev`)
"""

import argparse
import shutil
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from build_data import DE_LIJN, STIB, TEC, build

STOPS = [
    # id, name, lat, lon, parent
    ("GOS1", "GOSSELIES Place", 50.4706, 4.4342, ""),
    ("JUM1", "JUMET Hôtel de Ville", 50.4417, 4.4281, ""),
    ("CVH1", "CHARLEROI Ville Haute", 50.4127, 4.4410, ""),
    ("CGS", "CHARLEROI Gare du Sud", 50.4046, 4.4386, None),  # station
    ("CGS1", "CHARLEROI Gare du Sud Quai 1", 50.4047, 4.4384, "CGS"),
    ("CGS2", "CHARLEROI Gare du Sud Quai 2", 50.4045, 4.4389, "CGS"),
    ("CGSM", "CHARLEROI Gare du Sud Métro", 50.4048, 4.4392, "CGS"),
    ("MAR1", "MARCINELLE Église", 50.3920, 4.4370, ""),
    ("COU1", "COUILLET Bas", 50.3940, 4.4620, ""),
    ("GIL1", "GILLY Sart-Culpart", 50.4220, 4.4840, ""),
]

LINES = [
    # route id, short, long, colour, text, type, stops of direction 0, minutes between stops, weekday headway
    ("1", "1", "Gosselies - Charleroi", "E30613", "FFFFFF", 3, ["GOS1", "JUM1", "CVH1", "CGS1"], [6, 7, 4], 15),
    ("52", "52", "Charleroi - Couillet", "009FE3", "FFFFFF", 3, ["CGS2", "MAR1", "COU1"], [5, 6], 20),
    ("M1", "M1", "Charleroi - Gilly", "F39200", "000000", 1, ["CGSM", "CVH1", "GIL1"], [3, 5], 10),
]

FIRST, LAST = date(2026, 12, 1), date(2027, 1, 31)


def hhmmss(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def tables() -> dict[str, str]:
    stops = ["stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station"]
    for stop_id, name, lat, lon, parent in STOPS:
        station = parent is None
        stops.append(f"gs:tec:{stop_id},{name},{lat},{lon},{1 if station else 0},"
                     f"{'' if station or not parent else 'gs:tec:' + parent}")

    routes = ["route_id,route_short_name,route_long_name,route_color,route_text_color,route_type"]
    trips = ["route_id,service_id,trip_id,trip_headsign,direction_id"]
    times = ["trip_id,arrival_time,departure_time,stop_id,stop_sequence"]
    names = {s[0]: s[1] for s in STOPS}
    for route_id, short, long, colour, text, kind, path, gaps, headway in LINES:
        routes.append(f"gr:tec:{route_id},{short},{long},{colour},{text},{kind}")
        for direction in (0, 1):
            stops_in_order = path if direction == 0 else path[::-1]
            gaps_in_order = gaps if direction == 0 else gaps[::-1]
            headsign = names[stops_in_order[-1]].replace(" Quai 1", "").replace(" Quai 2", "").replace(" Métro", "")
            for service, every in (("W", headway), ("E", 30)):
                for start in range(5 * 60, 24 * 60, every):
                    trip_id = f"{short}-{direction}-{start // 60:02d}{start % 60:02d}-{service}"
                    trips.append(f"gr:tec:{route_id},{service},gt:tec:{trip_id},{headsign},{direction}")
                    t = start
                    for sequence, stop in enumerate(stops_in_order, 1):
                        times.append(f"gt:tec:{trip_id},{hhmmss(t)},{hhmmss(t)},gs:tec:{stop},{sequence}")
                        if sequence <= len(gaps_in_order):
                            t += gaps_in_order[sequence - 1]
    trips.append("gr:tec:52,W,gt:tec:52-0-1205-W,MARCINELLE Église,0")
    times.append("gt:tec:52-0-1205-W,12:05:00,12:05:00,gs:tec:CGS2,1")
    times.append("gt:tec:52-0-1205-W,12:10:00,12:10:00,gs:tec:MAR1,2")
    span = f"{FIRST:%Y%m%d},{LAST:%Y%m%d}"
    return {
        "routes.txt": "\n".join(routes) + "\n",
        "stops.txt": "\n".join(stops) + "\n",
        "trips.txt": "\n".join(trips) + "\n",
        "stop_times.txt": "\n".join(times) + "\n",
        "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
                        f"W,1,1,1,1,1,0,0,{span}\nE,0,0,0,0,0,1,1,{span}\n",
        # Christmas runs the weekend timetable.
        "calendar_dates.txt": "service_id,date,exception_type\nW,20261225,2\nE,20261225,1\n",
    }


def small_tables(route: str, routes: str, stops: list[tuple], trip, service: str, headsign: str, translations: str = "") -> dict[str, str]:
    """One line of two stops, ten minutes apart; `trip`: the id of the trip leaving at a minute of the day."""
    trips, times = ["route_id,service_id,trip_id,trip_headsign,direction_id"], ["trip_id,arrival_time,departure_time,stop_id,stop_sequence"]
    for start in range(5 * 60, 24 * 60, 15):
        trips.append(f"{route},{service},{trip(start)},{headsign},0")
        for i, (stop, *_) in enumerate(stops):
            times.append(f"{trip(start)},{hhmmss(start + 10 * i)},{hhmmss(start + 10 * i)},{stop},{i + 1}")
    return {
        "routes.txt": f"route_id,route_short_name,route_long_name,route_color,route_text_color,route_type\n{routes}\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\n" + "".join(f"{i},{name},{lat},{lon},0,\n" for i, name, lat, lon in stops),
        "trips.txt": "\n".join(trips) + "\n", "stop_times.txt": "\n".join(times) + "\n",
        "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
                        f"{service},1,1,1,1,1,1,1,{FIRST:%Y%m%d},{LAST:%Y%m%d}\n",
        **({"translations.txt": translations} if translations else {}),
    }


def other_tables() -> dict:
    return {
        STIB: small_tables("7", "7,71,FLAGEY - DELTA,000000,FFFFFF,3", [("0010F", "FLAGEY", 50.8275, 4.3725), ("20", "DELTA", 50.8180, 4.4040)],
                           lambda m: f"{m // 60:02d}{m % 60:02d}S", "S", "DELTA",
                           "table_name,field_name,language,translation,field_value\nstops,stop_name,fr,Flagey,FLAGEY\nstops,stop_name,nl,Flageyplein,FLAGEY\n"
                           "stops,stop_name,fr,Delta,DELTA\nstops,stop_name,nl,Delta,DELTA\n"),
        DE_LIJN: small_tables("gr:delijn:20010", "gr:delijn:20010,1,Flanders Expo - Wondelgem,FFDD00,000000,0",
                              [("gs:delijn:101", "Gent Sint-Pietersstation", 51.0357, 3.7105), ("gs:delijn:102", "Korenmarkt", 51.0545, 3.7220)],
                              lambda m: f"gt:delijn:2001_{m}_385_x_0f", "gc:delijn:385", "Wondelgem"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    with TemporaryDirectory() as work:
        archive = Path(work) / "fixture.zip"
        with ZipFile(archive, "w") as z:
            for name, text in tables().items():
                z.writestr(name, text)
        archives = {TEC: (archive, FIRST)}
        for network, texts in other_tables().items():
            archives[network] = (Path(work) / f"{network.id}.zip", FIRST)
            with ZipFile(archives[network][0], "w") as z:
                for name, text in texts.items():
                    z.writestr(name, text)
        everything = Path(work) / "networks"
        build(archives, everything)
        version = build({TEC: archives[TEC]}, args.output)
        for network in (STIB, DE_LIJN):
            shutil.copytree(everything / network.id, args.output / network.id)
        shutil.copy(everything / "version.json", args.output / "version-networks.json")
    print(f"Réseau de test écrit dans {args.output} (version {version})")


if __name__ == "__main__":
    main()
