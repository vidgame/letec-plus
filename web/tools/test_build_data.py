import json
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from build_data import build

TABLES = {
    "routes.txt": "route_id,route_short_name,route_long_name,route_color,route_text_color,route_type\n"
                  "gr:tec:R10,10,Alpha - Beta,FFCD00,000000,3\n"
                  "gr:tec:R2,2,Gamma - Beta,,,3\n",
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\n"
                 "gs:tec:P1,ALPHA,50.0,4.0,1,\n"
                 "gs:tec:A1,ALPHA Quai 1,50.0001,4.0001,0,gs:tec:P1\n"
                 "gs:tec:A2,ALPHA Quai 2,50.0002,4.0002,0,gs:tec:P1\n"
                 "gs:tec:B,BETA,50.01,4.01,0,\n"
                 "gs:tec:G,GAMMA,50.02,4.02,0,\n"
                 "gs:tec:Z,UNUSED,50.03,4.03,0,\n",
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id\n"
                 "gr:tec:R10,WEEK,gt:tec:t1,BETA,0\n"
                 "gr:tec:R10,WEEK,gt:tec:t2,BETA,0\n"
                 "gr:tec:R2,SUN,gt:tec:t3,BETA,1\n"
                 "gr:tec:R2,NEVER,gt:tec:t4,BETA,1\n",
    # Rows out of order on purpose; t2 runs past midnight and has a :30 second time that rounds up.
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
                      "gt:tec:t1,08:10:00,08:10:00,gs:tec:B,2\n"
                      "gt:tec:t1,08:00:00,08:00:00,gs:tec:A1,1\n"
                      "gt:tec:t2,23:55:00,23:55:00,gs:tec:A2,1\n"
                      "gt:tec:t2,24:05:30,24:05:30,gs:tec:B,2\n"
                      "gt:tec:t3,09:00:00,09:00:00,gs:tec:G,1\n"
                      "gt:tec:t3,09:20:00,09:20:00,gs:tec:B,2\n"
                      "gt:tec:t4,10:00:00,10:00:00,gs:tec:G,1\n"
                      "gt:tec:t4,10:20:00,10:20:00,gs:tec:B,2\n",
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
                    "WEEK,1,1,1,1,1,0,0,20261207,20261213\n"
                    "SUN,0,0,0,0,0,0,1,20261207,20261213\n"
                    "NEVER,0,0,0,0,0,0,0,20261207,20261213\n",
    "calendar_dates.txt": "service_id,date,exception_type\nWEEK,20261208,2\nSUN,20261212,1\n",
}


class BuildDataTest(unittest.TestCase):
    def build(self):
        work = Path(self.enterContext(TemporaryDirectory()))
        archive = work / "gtfs.zip"
        with ZipFile(archive, "w") as z:
            for name, text in TABLES.items():
                z.writestr(name, ("﻿" if name == "stops.txt" else "") + text)
        out = work / "data"
        version = build(archive, out, date(2026, 12, 7))
        return out, version

    def test_output_layout_and_content(self):
        out, version = self.build()
        self.assertEqual(json.loads((out / "version.json").read_text()), {"v": version, "published": "2026-12-07"})
        root = out / version
        meta = json.loads((root / "meta.json").read_text())
        stops = json.loads((root / "stops.json").read_text())

        # Routes sorted by number: "2" before "10"; empty colours get defaults; the never-running trip is dropped.
        self.assertEqual([r[0] for r in meta["routes"]], ["2", "10"])
        self.assertEqual(meta["routes"][0][2:4], ["777777", "FFFFFF"])
        self.assertEqual(meta["day0"], "2026-12-07")
        week, sunday = (meta["services"][i] for i in (1, 0))
        self.assertEqual(week, "10111")  # Monday, Tuesday removed, Wednesday to Friday
        self.assertEqual(sunday, "0000011")  # extra Saturday 12, then Sunday 13

        self.assertEqual(stops["id"], ["A1", "A2", "B", "G"])  # unused stop dropped, prefix removed
        places = [stops["names"][stops["places"][g]] for g in stops["g"]]
        self.assertEqual(places, ["ALPHA", "ALPHA", "BETA", "GAMMA"])
        self.assertEqual(stops["r"], [[1], [1], [0, 1], [0]])
        self.assertEqual(stops["y"], [5000010, 10, 980, 1000])  # first value, then differences
        self.assertEqual(stops["names"][-1], "ALPHA")  # the station name, added after the stop names

        route10 = json.loads((root / "r" / "1.json").read_text())
        self.assertEqual(len(route10["p"]), 2)  # A1→B and A2→B are two patterns
        trips = {t[0]: t for p in route10["p"] for t in p["t"]}
        self.assertEqual(trips["t1"][2:], [480, 10])
        self.assertEqual(trips["t2"][2:], [1435, 11])  # 23:55 then 24:05:30 rounded to 24:06

    def test_same_input_gives_same_version(self):
        _, first = self.build()
        _, second = self.build()
        self.assertEqual(first, second)


if __name__ == "__main__":
    unittest.main()
