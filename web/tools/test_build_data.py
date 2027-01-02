import gzip
import json
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from build_data import DE_LIJN, STIB, Network, Previous, TEC, build, decode_line, decode_stops, encode_line, encode_stops, number_by_time, Stop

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


MONDAY = date(2026, 12, 7)


class BuildDataTest(unittest.TestCase):
    def setUp(self):
        self.work = Path(self.enterContext(TemporaryDirectory()))
        self.count = 0

    def archive(self, **changes) -> Path:
        """The archive above; changes: table name without ".txt" -> [(old text, new text), …]"""
        self.count += 1
        path = self.work / f"{self.count}.zip"
        with ZipFile(path, "w") as z:
            for name, text in TABLES.items():
                for old, new in changes.get(name.removesuffix(".txt"), []):
                    self.assertIn(old, text)
                    text = text.replace(old, new)
                z.writestr(name, ("\ufeff" if name == "stops.txt" else "") + text)
        return path

    def build(self, published=MONDAY, previous=None, **changes) -> Path:
        archive = self.archive(**changes)
        out = self.work / f"data{self.count}"
        build({TEC: (archive, published)}, out, previous and Previous(str(previous)))
        return out

    def read(self, out: Path, network="tec"):
        """(index, {line: patterns}, stops)"""
        text, parts = Previous(str(out)).network(network)
        index = json.loads(text)
        for key, part in parts.items():  # each part is there on its own too
            self.assertEqual((out / network / f"{key}.json").read_text(encoding="utf-8"), part)
        return index, {r[5]: decode_line(parts[r[6]]) for r in index["routes"]}, decode_stops([parts[k] for k in index["stops"]])

    def new_files(self, before: Path, after: Path) -> list[str]:
        names = lambda out: {f.name for f in (out / "tec").iterdir()}
        return sorted(names(after) - names(before))

    def test_output_layout_and_content(self):
        out = self.build()
        index, lines, stops = self.read(out)
        version = json.loads((out / "version.json").read_text())
        self.assertEqual((version["format"], version["published"]), (2, "2026-12-07"))
        self.assertEqual([n["id"] for n in version["networks"]], ["tec"])

        # Routes sorted by number: "2" before "10"; empty colours get defaults; the never-running trip is dropped.
        self.assertEqual([r[0] for r in index["routes"]], ["2", "10"])
        self.assertEqual(index["routes"][0][2:4], ["777777", "FFFFFF"])
        self.assertEqual(index["day0"], "2026-12-07")
        self.assertEqual(index["services"], {"WEEK": "10111",  # Monday, Tuesday removed, Wednesday to Friday
                                             "SUN": "0000011"})  # extra Saturday 12, then Sunday 13

        self.assertEqual({s.id for s in stops}, {"A1", "A2", "B", "G"})  # unused stop dropped, prefix removed
        by_id = {s.id: s for s in stops}
        self.assertEqual([by_id[i].place_name for i in ("A1", "A2", "B", "G")], ["ALPHA", "ALPHA", "BETA", "GAMMA"])
        self.assertEqual([by_id[i].routes for i in ("A1", "A2", "B", "G")], [("R10",), ("R10",), ("R10", "R2"), ("R2",)])
        self.assertEqual((by_id["B"].y, by_id["B"].x), (5001000, 401000))

        self.assertEqual(len(lines["R10"]), 2)  # A1→B and A2→B are two patterns
        trips = {t[2]: t for patterns in lines.values() for p in patterns.values() for t in p}
        self.assertEqual(trips["t1"], ("WEEK", 480, "t1", (10,)))
        self.assertEqual(trips["t2"], ("WEEK", 1435, "t2", (11,)))  # 23:55 then 24:05:30 rounded to 24:06
        self.assertEqual(set(trips), {"t1", "t2", "t3"})

    def test_stops_where_one_may_only_get_on_or_off(self):
        # t1 gains a middle stop to get off at; "no drop-off" at the first stop says nothing new.
        rows = [("arrival_time,departure_time,stop_id,stop_sequence\n", "arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n"),
                ("gt:tec:t1,08:10:00,08:10:00,gs:tec:B,2\n", "gt:tec:t1,08:10:00,08:10:00,gs:tec:B,3,1,0\ngt:tec:t1,08:05:00,08:05:00,gs:tec:G,2,1,0\n"),
                ("gt:tec:t1,08:00:00,08:00:00,gs:tec:A1,1\n", "gt:tec:t1,08:00:00,08:00:00,gs:tec:A1,1,0,1\n")]
        _, lines, _ = self.read(self.build(stop_times=rows))
        self.assertEqual({t[2]: key[3] for key, trips in lines["R10"].items() for t in trips}, {"t1": (1, 1), "t2": ()})

    def test_encodings_give_back_what_they_were_given(self):
        line = {((3, 900, 2), "Émile", 0, (0, 1, 1, 3)): [("A", 470, "12-A", (3, 4)), ("A", 480, "9-A", (3, 4)), ("B", 400, "77_x", (5, 4))],
                ((2, 3), "", 1, ()): [("B", 1500, "sans numéro", (0,)), ("B", 1501, "007-B", (0,))]}
        self.assertEqual(decode_line(encode_line(line)), {key: sorted(trips) for key, trips in line.items()})
        names = ["LIÈGE Gare", "LIÈGE Gare", "LIÈGE Opéra", "12|x", "", "A"] * 50  # three parts
        stops = [Stop(f"S{i}", name, 5000000 - i, 400000 + 7 * i, i - i % 3, names[i - i % 3] if i % 6 > 2 else "Pôle", ("1",) * (i % 2))
                 for i, name in enumerate(names)]
        parts = encode_stops(stops)
        self.assertEqual(len(parts), 3)
        self.assertEqual(decode_stops(parts), stops)

    def test_same_input_gives_same_files(self):
        self.assertEqual(self.new_files(self.build(), self.build()), [])

    def test_a_quiet_day_changes_nothing_but_the_date(self):
        first = self.build()
        # Wednesday: Monday has left the archive, nothing else is new.
        second = self.build(date(2026, 12, 9), first, calendar=[("20261207", "20261209")], calendar_dates=[("WEEK,20261208,2\n", "")])
        self.assertEqual(self.new_files(first, second), [])
        before, after = (json.loads((out / "version.json").read_text()) for out in (first, second))
        self.assertEqual(before["v"], after["v"])
        self.assertEqual((before["published"], after["published"]), ("2026-12-07", "2026-12-09"))

    def test_trips_that_no_longer_run_do_not_change_a_line(self):
        first = self.build()
        # Saturday: the weekday service is over and gone from the archive, with its line.
        gone = [("gr:tec:R10,WEEK,gt:tec:t1,BETA,0\ngr:tec:R10,WEEK,gt:tec:t2,BETA,0\n", "")]
        second = self.build(date(2026, 12, 12), first, trips=gone)
        self.assertFalse([f for f in self.new_files(first, second) if f == f"{self.read(second)[0]['routes'][0][6]}.json"])
        index, lines, stops = self.read(second)
        self.assertEqual(list(lines), ["R2"])
        # Its stops keep their numbers, but are no longer served.
        self.assertEqual([s.id for s in stops], [s.id for s in self.read(first)[2]])
        self.assertEqual({s.id: s.routes for s in stops}, {"A1": (), "A2": (), "B": ("R2",), "G": ("R2",)})

    def test_one_trip_moved_changes_one_line(self):
        first = self.build()
        second = self.build(date(2026, 12, 8), first, stop_times=[("t3,09:20:00,09:20:00", "t3,09:25:00,09:25:00")])
        new = self.new_files(first, second)
        index, lines, _ = self.read(second)
        self.assertEqual(new, sorted([f"{index['routes'][0][6]}.json", f"routes-{index['bundles']['routes']}.txt", f"routes-{index['bundles']['routes']}.bin",
                                      *(f.name for f in (second / "tec").glob("index-*"))]))
        self.assertEqual([t[3] for p in lines["R2"].values() for t in p], [(25,)])

    def test_new_stops_come_after_the_others(self):
        first = self.build()
        second = self.build(MONDAY, first, stops=[("gs:tec:Z,UNUSED", "gs:tec:0,NEW")],
                            stop_times=[("gt:tec:t3,09:00:00,09:00:00,gs:tec:G,1", "gt:tec:t3,09:00:00,09:00:00,gs:tec:0,1")])
        before, after = self.read(first), self.read(second)
        self.assertEqual([s.id for s in after[2]], [s.id for s in before[2]] + ["0"])
        self.assertEqual(before[0]["routes"][1], after[0]["routes"][1])  # the line that does not call there

    def test_a_new_edition_of_a_line_leaves_the_stops_alone(self):
        name = lambda edition: {t: [("gr:tec:R2,", f"gr:tec:R2-{edition},")] for t in ("routes", "trips")}
        first = self.build(**name(100))
        second = self.build(MONDAY, first, **name(101))
        index, lines, stops = self.read(second)
        self.assertEqual(list(lines), ["R2-101", "R10"])
        self.assertEqual({s.id: s.routes for s in stops}["G"], ("R2",))
        self.assertEqual(self.new_files(first, second), [f.name for f in (second / "tec").glob("index-*")])

    def test_a_change_of_calendar_changes_the_index(self):
        first = self.build()
        second = self.build(date(2026, 12, 8), first, calendar_dates=[("SUN,20261212,1", "SUN,20261211,1")])
        self.assertEqual(self.new_files(first, second), [f.name for f in (second / "tec").glob("index-*")])

    def test_a_previous_publication_in_the_old_format_is_ignored(self):
        old = self.work / "old"
        old.mkdir()
        (old / "version.json").write_text('{"v": "0123456789ab", "published": "2026-12-06"}')
        self.assertEqual(self.new_files(self.build(), self.build(previous=old)), [])

    def test_a_second_network_lives_beside_the_first(self):
        other = Network("autre", "Autre", "", trip="gt:tec:", stop="gs:tec:", route="gr:tec:")
        archive, out = self.archive(), self.work / "both"
        build({TEC: (archive, MONDAY)}, out)
        alone = json.loads((out / "version.json").read_text())
        build({TEC: (archive, MONDAY), other: (archive, date(2026, 12, 8))}, out)
        both = json.loads((out / "version.json").read_text())
        self.assertEqual([n["id"] for n in both["networks"]], ["tec", "autre"])
        self.assertEqual(both["networks"][0], alone["networks"][0])
        self.assertNotEqual(both["v"], alone["v"])
        self.assertEqual(self.read(out)[2], self.read(out, "autre")[2])
        for entry in both["networks"]:  # told before the download is made
            self.assertEqual((entry["lines"], sorted(entry["bytes"])), (2, ["routes", "stops"]))
            self.assertGreater(entry["bytes"]["stops"], 100)

    def small(self, network, **tables) -> tuple[dict, dict, list]:
        """A network of one day and one service, "S", published alone."""
        path, out = self.work / "small.zip", self.work / network.id
        calendar = "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" + tables.pop("service") + ",1,1,1,1,1,1,1,20261207,20261207\n"
        with ZipFile(path, "w") as z:
            for name, text in {**tables, "calendar": calendar}.items():
                z.writestr(f"{name}.txt", text)
        build({network: (path, MONDAY)}, out)
        return self.read(out, network.id)

    def test_stib_names_in_two_languages_and_stops_of_one_name_together(self):
        index, lines, stops = self.small(
            STIB, service="S",
            routes="route_id,route_short_name,route_long_name,route_type\n7,71,A - B,3\n",
            stops="stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\n0010F,MIDI,50.83,4.33,0,\n20,MIDI,50.831,4.33,0,\n30,MIDI,50.90,4.33,0,\n",
            trips="route_id,service_id,trip_id,trip_headsign,direction_id\n7,S,123S,MIDI,0\n",
            stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence\n123S,08:00:00,08:00:00,0010F,1\n123S,08:05:00,08:05:00,20,2\n123S,08:09:00,08:09:00,30,3\n",
            translations="table_name,field_name,language,translation,field_value\nstops,stop_name,fr,Midi,MIDI\nstops,stop_name,nl,Zuid,MIDI\n")
        self.assertEqual((index["nl"], index["routes"][0][0], list(lines)), ({"Midi": "Zuid"}, "71", ["71"]))
        self.assertEqual([(s.id, s.name, s.place) for s in stops], [("0010F", "Midi", 0), ("20", "Midi", 0), ("30", "Midi", 2)])
        [(key, trips)] = lines["71"].items()
        self.assertEqual((key[1], [t[2] for t in trips]), ("Midi", ["481-S"]))  # 08:00: no live data names its trips

    def test_trips_named_by_time_have_each_their_own_id(self):
        key, other = ((1, 2), "A", 0, ()), ((2, 1), "B", 1, ())
        trips = [("S", 0, "9S", (5,)), ("S", 0, "4S", (6,)), ("T", 0, "9T", (5,))]
        named = number_by_time({other: [("S", 0, "7S", (5,))], key: trips})
        self.assertEqual([t[2] for t in named[key]], ["1-S", "2001-S", "1-T"])
        self.assertEqual([t[2] for t in named[other]], ["4001-S"])
        self.assertEqual(named, number_by_time({key: trips[::-1], other: [("S", 0, "8S", (5,))]}))  # whatever the archive calls them

    def test_bundles_are_also_written_gzipped(self):
        _, out = self.work, self.work / "packed"
        build({TEC: (self.archive(), MONDAY)}, out)
        bundles = sorted((out / "tec").glob("*.txt"))
        self.assertEqual(len(bundles), 2)
        for bundle in bundles:
            self.assertEqual(gzip.decompress(bundle.with_suffix(".bin").read_bytes()), bundle.read_bytes())

    def test_de_lijn_has_one_line_for_both_ways_and_short_trip_ids(self):
        index, lines, _ = self.small(
            DE_LIJN, service="gc:delijn:385",
            routes="route_id,route_short_name,route_long_name,route_type\ngr:delijn:10010,1,A - B,0\ngr:delijn:10011,1,A - B,0\n",
            stops="stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\ngs:delijn:1,A,51.2,4.4,0,\ngs:delijn:2,B,51.21,4.4,0,\n",
            trips="route_id,service_id,trip_id,trip_headsign,direction_id\n"
                  "gr:delijn:10010,gc:delijn:385,gt:delijn:1001_12_385_x_9f,B,0\ngr:delijn:10011,gc:delijn:385,gt:delijn:1001_13_385_x_7c,A,1\n",
            stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
                       "gt:delijn:1001_12_385_x_9f,08:00:00,08:00:00,gs:delijn:1,1\ngt:delijn:1001_12_385_x_9f,08:05:00,08:05:00,gs:delijn:2,2\n"
                       "gt:delijn:1001_13_385_x_7c,09:00:00,09:00:00,gs:delijn:2,1\ngt:delijn:1001_13_385_x_7c,09:05:00,09:05:00,gs:delijn:1,2\n")
        self.assertNotIn("nl", index)
        self.assertEqual(list(lines), ["1001"])
        self.assertEqual(sorted(t[2] for trips in lines["1001"].values() for t in trips), [f"{n}-{s}" for n in (12, 13) for s in index["services"]])

    def test_a_network_that_fails_keeps_what_is_published(self):
        other = Network("autre", "Autre", "", trip="gt:tec:", stop="gs:tec:", route="gr:tec:")
        archive, online, out = self.archive(), self.work / "online", self.work / "night"
        build({TEC: (archive, MONDAY), other: (archive, MONDAY)}, online)
        bad = self.work / "bad.zip"
        bad.write_bytes(b"not an archive")
        moved = self.archive(stop_times=[("08:00:00,08:00:00", "08:01:00,08:01:00")])
        for source in (OSError("503"), (bad, MONDAY), (archive, date(2027, 6, 1))):  # down, damaged, out of date
            failed = []
            build({TEC: (moved, MONDAY), other: source}, out, Previous(str(online)), failed)
            self.assertEqual(failed, ["autre"])
            files = lambda base: {f.name: f.read_bytes() for f in (base / "autre").iterdir()}
            self.assertEqual(files(out), files(online))
            self.assertNotEqual(self.read(out)[1], self.read(online)[1])
            entries = [json.loads((base / "version.json").read_text())["networks"] for base in (online, out)]
            self.assertEqual(entries[0][1], entries[1][1])
        # Never published yet: left out.
        failed = []
        build({TEC: (archive, MONDAY), STIB: OSError("503")}, out, Previous(str(online)), failed)
        self.assertEqual((failed, [n["id"] for n in json.loads((out / "version.json").read_text())["networks"]]), (["stib"], ["tec"]))
        # Nothing to take the files from, or nothing new at all (the TEC alone on the official site): the site stays as it is.
        with self.assertRaises(OSError):
            build({TEC: (archive, MONDAY), STIB: OSError("503")}, out)
        with self.assertRaises(OSError):
            build({TEC: OSError("503")}, out, Previous(str(online)))


class DeLijnTest(unittest.TestCase):
    """One route per direction, services numbered afresh and trip ids with a new end in each archive."""

    def setUp(self):
        self.work = Path(self.enterContext(TemporaryDirectory()))

    def publish(self, name, published, calendar, trips, previous=None):
        """calendar: {service: days of December}; trips: [(route, service, number, minute)]"""
        path = self.work / f"{name}.zip"
        rows = lambda head, lines: "\n".join([head, *lines]) + "\n"
        ids = [f"gt:delijn:{r[:4]}_{n}_{name}{i}" for i, (r, _, n, _) in enumerate(trips)]
        with ZipFile(path, "w") as z:
            z.writestr("routes.txt", rows("route_id,route_short_name,route_long_name,route_type", [
                "gr:delijn:30441,44,Linden - Leuven,3", "gr:delijn:30440,44,Leuven - Linden,3"]))
            z.writestr("stops.txt", rows("stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station", [
                "gs:delijn:1,Leuven Station,50.8,4.7,0,", "gs:delijn:2,Linden Dorp,50.9,4.8,0,"]))
            z.writestr("trips.txt", rows("route_id,service_id,trip_id,trip_headsign,direction_id,trip_short_name", [
                f"gr:delijn:{r},gc:delijn:{s},{i},X,{r[-1]},{n}" for i, (r, s, n, _) in zip(ids, trips)]))
            z.writestr("stop_times.txt", rows("trip_id,arrival_time,departure_time,stop_id,stop_sequence", [
                f"{i},08:{m + at * 9:02d}:00,08:{m + at * 9:02d}:00,gs:delijn:{stop},{at + 1}"
                for i, (r, _, _, m) in zip(ids, trips) for at, stop in enumerate((1, 2) if r[-1] == "0" else (2, 1))]))
            z.writestr("calendar_dates.txt", rows("service_id,date,exception_type", [
                f"gc:delijn:{s},202612{d:02d},1" for s, days in calendar.items() for d in days]))
        out = self.work / name
        build({DE_LIJN: (path, date(2026, 12, published))}, out, previous and Previous(str(previous)))
        text, parts = Previous(str(out)).network("delijn")
        index = json.loads(text)
        return out, index, {r[5]: decode_line(parts[r[6]]) for r in index["routes"]}

    TRIPS = [("30440", "1", 5, 0), ("30441", "1", 6, 10), ("30440", "2", 5, 20), ("30440", "3", 7, 30)]

    def test_both_directions_are_one_line_with_short_trip_ids(self):
        _, index, lines = self.publish("a", 7, {"1": [7, 8], "2": [9], "3": [7, 8]}, self.TRIPS)
        self.assertEqual([r[:2] + [r[5]] for r in index["routes"]], [["44", "Leuven - Linden", "3044"]])
        # Services 1 and 3 run the same days: they are one.
        self.assertEqual(sorted(index["services"].values()), ["001", "11"])
        trips = sorted((key[2], start, trip.split("-")[0]) for key, list_ in lines["3044"].items() for _, start, trip, _ in list_)
        self.assertEqual(trips, [(0, 480, "5"), (0, 500, "5"), (0, 510, "7"), (1, 490, "6")])

    def test_new_numbers_for_the_same_services_change_nothing(self):
        before, _, _ = self.publish("a", 7, {"1": [7, 8], "2": [9], "3": [8]}, self.TRIPS)
        # The day after: the 7th is gone, which makes 1 and 3 alike, and every service has another number.
        after, _, _ = self.publish("b", 8, {"31": [8], "12": [9], "23": [8]},
                                   [(r, {"1": "31", "2": "12", "3": "23"}[s], n, m) for r, s, n, m in self.TRIPS], before)
        names = lambda out: {f.name for f in (out / "delijn").iterdir()}
        self.assertEqual(names(after), names(before))
        # The same trips shared out otherwise: number 5 of the 8th and the 9th is now in one service, 7 in two.
        before, _, _ = self.publish("d", 7, {"1": [7], "2": [8, 9]}, [("30440", "1", 5, 0), ("30440", "2", 5, 0), ("30440", "2", 7, 30)])
        after2, _, _ = self.publish("e", 7, {"4": [7, 8, 9], "5": [8], "6": [9]}, [("30440", "4", 5, 0), ("30440", "5", 7, 30), ("30440", "6", 7, 30)], before)
        self.assertEqual(names(after2), names(before))
        # A trip moved: the line and the index, nothing else; and the names still tell the right days.
        moved, index, lines = self.publish("c", 8, {"4": [8], "5": [9], "6": [8]},
                                           [("30440", "4", 5, 1), ("30441", "4", 6, 10), ("30440", "5", 5, 20), ("30440", "6", 7, 30)], after)
        self.assertEqual(len([n for n in names(moved) - names(after) if not n.startswith(("routes-", "index-"))]), 1)
        day = lambda service, d: index["services"][service][(date(2026, 12, d) - date.fromisoformat(index["day0"])).days:][:1] == "1"
        runs = {(start, d) for trips in lines["3044"].values() for service, start, _, _ in trips for d in (8, 9) if day(service, d)}
        self.assertEqual(runs, {(481, 8), (490, 8), (500, 9), (510, 8)})


if __name__ == "__main__":
    unittest.main()
