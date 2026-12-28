from datetime import date, datetime, time, timedelta, timezone
import io
import json
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile
from zoneinfo import ZoneInfo

from server import delay_stats
from server.delay_stats import Observation


def gtfs(tables: dict) -> ZipFile:
    buffer = io.BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, rows in tables.items():
            archive.writestr(name, "\r\n".join(rows) + "\r\n")
    buffer.seek(0)
    return ZipFile(buffer)


TABLES = {
    "trips.txt": ["trip_id,route_id,service_id,direction_id", "t1,R1,S,0", "t2,R1,S,1", "loop,R2,S,0"],
    "stop_times.txt": [
        "trip_id,stop_sequence,stop_id,arrival_time,departure_time",
        "t1,1,A,08:00:00,08:00:00",
        "t1,2,B,08:10:00,08:11:00",
        "t1,3,C,25:05:00,25:05:00",
        "t2,1,C,09:00:00,09:00:00",
        "loop,1,A,10:00:00,10:00:00",
        "loop,2,B,10:05:00,10:05:00",
        "loop,3,A,10:10:00,10:10:00",
    ],
}


def row(trip_id, stops, service_date="20261207", cancelled=0):
    return {"service_date": service_date, "trip_id": trip_id, "route_id": "", "direction_id": None,
            "start_time": "", "cancelled": cancelled, "trip_delay": None, "stops": json.dumps(stops),
            "first_seen": 0, "last_seen": 0}


BRUSSELS = ZoneInfo("Europe/Brussels")


def epoch(day: date, seconds: int) -> int:
    """GTFS time of a service day as a Unix time, computed here without delay_stats: local noon minus 12 h.

    Deliberately independent of service_day_start, so that a mistake there cannot also hide in the expected values."""
    return int(datetime.combine(day, time(12), BRUSSELS).timestamp()) - 12 * 3600 + seconds


class ServiceDayStartTest(unittest.TestCase):
    def test_noon_minus_twelve_hours_on_daylight_saving_days(self):
        spring = delay_stats.service_day_start(date(2026, 3, 29))
        autumn = delay_stats.service_day_start(date(2026, 10, 25))
        ordinary = delay_stats.service_day_start(date(2026, 6, 15))
        self.assertEqual(spring.astimezone(BRUSSELS).isoformat(), "2026-03-28T23:00:00+01:00", "not local midnight")
        self.assertEqual(autumn.astimezone(BRUSSELS).isoformat(), "2026-10-25T01:00:00+02:00")
        self.assertEqual(ordinary.astimezone(BRUSSELS).isoformat(), "2026-06-15T00:00:00+02:00")
        # A bus at 08:00 on the spring-forward day leaves at 06:00 UTC, as in the web app (epochOf).
        self.assertEqual((spring + timedelta(hours=8)).astimezone(timezone.utc).hour, 6)

    def test_matches_the_independent_computation_every_day_of_the_year(self):
        day = date(2026, 1, 1)
        while day.year == 2026:
            self.assertEqual(int(delay_stats.service_day_start(day).timestamp()), epoch(day, 0), day.isoformat())
            day += timedelta(days=1)


class ResolveTest(unittest.TestCase):
    def setUp(self):
        self.schedule = delay_stats.load_schedule(gtfs(TABLES), {"t1", "t2", "loop"})

    def test_loads_only_the_requested_trips(self):
        self.assertEqual(set(delay_stats.load_schedule(gtfs(TABLES), {"t2"})), {"t2"})
        self.assertEqual(self.schedule["t1"].stops[2], ("B", 8 * 3600 + 600, 8 * 3600 + 660))
        self.assertEqual(self.schedule["t1"].direction_id, "0")

    def test_time_to_the_second_when_it_agrees_with_the_delay(self):
        day = date(2026, 12, 7)
        observations, _, report = delay_stats.resolve([row("t1", [
            [1, "A", "a", 60, None, 0, 1],
            [2, "B", "d", None, epoch(day, 8 * 3600 + 660 + 150), 0, 1],  # departure: compared with 08:11
            [3, "C", "a", -30, epoch(day, 0), 0, 1],  # time far from the delay (a planned time?): delay wins
        ])], self.schedule)
        self.assertEqual([(o.stop_id, o.planned, o.delay) for o in observations],
                         [("A", 28800, 60), ("B", 29460, 150), ("C", 90300, -30)])
        self.assertEqual(report["unmatched_stops"], 0)
        # As TEC publishes it: predicted time to the second, delay rounded to the minute.
        observations, _, _ = delay_stats.resolve(
            [row("t1", [[1, "A", "a", 300, epoch(day, 8 * 3600 + 305), 0, 1]])], self.schedule)
        self.assertEqual(observations[0].delay, 305)

    def test_trips_missing_from_the_gtfs_are_resolved_from_the_feed(self):
        day = date(2026, 12, 7)
        stored = row("new", [[1, "A", "a", 120, epoch(day, 7 * 3600 + 125), 0, 1], [2, "B", None, None, None, 1, 0]])
        stored.update(route_id="R9", direction_id=1)
        observations, _, report = delay_stats.resolve([stored, row("ghost", [])], self.schedule)
        self.assertEqual([(o.route_id, o.direction_id, o.stop_id, o.planned, o.delay) for o in observations],
                         [("R9", "1", "A", 7 * 3600 + 5, 120)])
        self.assertEqual((report["resolved_from_feed"], report["unknown_trips"]), (1, 1))
        gone = row("gone", [], cancelled=1)
        gone.update(route_id="R9", direction_id=0, start_time="07:40:00")
        _, cancelled, report = delay_stats.resolve([gone], self.schedule)
        self.assertEqual([(o.route_id, o.direction_id, o.planned) for o in cancelled], [("R9", "0", 7 * 3600 + 2400)])
        self.assertEqual(report["cancelled_trips"], 1)

    def test_a_stop_the_trip_had_not_reached_is_not_an_observation(self):
        day = date(2026, 12, 18)
        stored = row("new", [[1, "A", "a", 120, epoch(day, 7 * 3600 + 120), 0, 1], [2, "B", "a", 600, epoch(day, 8 * 3600), 0, 0]])
        stored.update(service_date="20261218", route_id="R1", direction_id=0)
        observations, _, report = delay_stats.resolve([stored], {})
        self.assertEqual([o.stop_id for o in observations], ["A"])
        self.assertEqual(report["not_passed"], 1)

    def test_after_midnight_times_count_from_the_service_day(self):
        day = date(2026, 12, 7)
        observations, _, _ = delay_stats.resolve(
            [row("t1", [[3, "C", "a", None, epoch(day, 25 * 3600 + 5 * 60 + 40), 0, 1]])], self.schedule)
        self.assertEqual(observations[0].delay, 40)

    def test_stop_ids_alone_are_used_only_when_unambiguous(self):
        observations, _, report = delay_stats.resolve([row("loop", [
            ["id:A", "A", "a", 60, None, 0, 1],
            ["id:B", "B", "a", 90, None, 0, 1],
        ])], self.schedule)
        self.assertEqual([(o.stop_id, o.delay) for o in observations], [("B", 90)])
        self.assertEqual(report["unmatched_stops"], 1)

    def test_skips_unknown_trips_mismatched_stops_and_implausible_values(self):
        observations, cancelled, report = delay_stats.resolve([
            row("ghost", []),
            row("t1", [[1, "Z", "a", 60, None, 0, 1], [2, "B", "a", 99999, None, 0, 1], [3, "C", None, None, None, 1, 0]]),
            row("t2", [], cancelled=1),
        ], self.schedule)
        self.assertEqual(report["unknown_trips"], 1)
        self.assertEqual(report["unmatched_stops"], 1)
        self.assertEqual(report["implausible"], 1)
        self.assertEqual([(o.stop_id, o.delay) for o in observations], [("C", None)])
        self.assertEqual([(o.trip_id, o.stop_id) for o in cancelled], [("t2", "C")])


class StatsTest(unittest.TestCase):
    calendar = {"public_holidays": {date(2026, 12, 25)}, "school_holidays": [(date(2026, 12, 21), date(2027, 1, 3))]}

    def test_day_types(self):
        kinds = [delay_stats.day_type(date(2026, 12, d), self.calendar) for d in (14, 19, 20, 22, 25)]
        self.assertEqual(kinds, ["semaine", "samedi", "dimanche", "vacances", "dimanche"])

    def observations(self, days, delay_for):
        return [Observation(day, "R1", "0", "A", 8 * 3600 + 300, delay_for(i, day), f"t{i}")
                for day in days for i in range(3)]

    def test_aggregates_with_a_minimum_and_a_route_fallback(self):
        mondays = [date(2026, 11, 2) + timedelta(weeks=w) for w in range(3)]
        observations = self.observations(mondays, lambda i, _: 60 * i)  # 9 observations: 0, 60, 120 s
        observations.append(Observation(mondays[0], "R1", "0", "B", 8 * 3600, 600, "t0"))
        stats = delay_stats.aggregate(observations, [], self.calendar, min_samples=8)
        self.assertEqual(stats["stops"], {("R1", "0", "A", "semaine", 16): (9, 60, 120, 0, 0)})
        self.assertEqual(stats["routes"][("R1", "0", "semaine", 16)][:2], (10, 60))
        # Stop B has too few observations: the route bucket answers for it.
        self.assertEqual(delay_stats.predict(stats, Observation(mondays[0], "R1", "0", "B", 8 * 3600, 0), self.calendar), 60)

    def test_a_bucket_needs_several_different_days(self):
        # One bus, 10 stops: 10 observations of the line, but a single day decides them all.
        def bus(day):
            return [Observation(day, "R1", "0", f"S{i}", 8 * 3600 + 60 * i, 600, "t0") for i in range(10)]
        mondays = [date(2026, 11, 2) + timedelta(weeks=w) for w in range(3)]
        two_days = bus(mondays[0]) + bus(mondays[1])
        self.assertEqual(delay_stats.aggregate(two_days, [], self.calendar)["routes"], {})
        self.assertEqual(delay_stats.aggregate(two_days + bus(mondays[2]), [], self.calendar)["routes"],
                         {("R1", "0", "semaine", 16): (30, 600, 600, 100, 0)})
        # Same rule for a stop: 10 buses there on one day are not enough.
        stop = [Observation(mondays[0], "R1", "0", "A", 8 * 3600, 600, f"t{i}") for i in range(10)]
        self.assertEqual(delay_stats.aggregate(stop, [], self.calendar), {"stops": {}, "routes": {}})
        self.assertEqual(len(delay_stats.aggregate(stop, [], self.calendar, min_days=1)["stops"]), 1)

    def test_evaluation_compares_with_the_timetable_on_the_last_days(self):
        days = [date(2026, 11, 2) + timedelta(days=d) for d in range(0, 21) if (date(2026, 11, 2) + timedelta(days=d)).weekday() < 5]
        observations = self.observations(days, lambda i, day: 240 + 10 * i)
        result = delay_stats.evaluate(observations, [], self.calendar, test_days=5, min_samples=8)
        self.assertEqual(result["test_observations"], 15)
        self.assertEqual(result["coverage"], 1.0)
        self.assertEqual(result["mae_timetable_s"], 250)
        self.assertLess(result["mae_prediction_s"], 15)
        with self.assertRaises(ValueError):
            delay_stats.evaluate(observations, [], self.calendar, test_days=len(days))

    def test_evaluation_scores_every_predictor_on_the_same_passages(self):
        mondays = [date(2026, 11, 2) + timedelta(weeks=w) for w in range(5)]
        # Stop A is always 5 min late, stop B on time: the line bucket alone is wrong for both.
        observations = [Observation(day, "R1", "0", stop, 8 * 3600, delay, f"t{i}")
                        for day in mondays for stop, delay in (("A", 300), ("B", 0)) for i in range(10)]
        result = delay_stats.evaluate(observations, [], self.calendar, test_days=1, min_samples=8)
        scores = result["predictors"]
        self.assertEqual(set(scores), {"horaire", "ligne", "arret", "mixte"})
        self.assertEqual(scores["arret"]["mae_s"], 0)
        self.assertGreater(scores["ligne"]["mae_s"], scores["mixte"]["mae_s"])
        self.assertEqual(result["best"], "arret")
        report = delay_stats.markdown_report({"trips": 1}, len(observations), mondays, result, None)
        self.assertIn("| arret **(meilleure)** | 0 s |", report)

    def test_history_files_round_trip_compressed(self):
        rows = [row("t1", [[1, "A", "a", 60, None, 0, 1]])]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "history.ndjson.xz"
            delay_stats.write_history_file(path, rows)
            self.assertEqual(delay_stats.read_history_file(path), rows)

    def test_encode_is_stable(self):
        stats = {"stops": {("R", "0", "A", "semaine", 16): (9, 60, 120, 11, 0)}, "routes": {}}
        first = delay_stats.encode(stats, [date(2026, 11, 2)], 8)
        self.assertEqual(first, delay_stats.encode(dict(stats), [date(2026, 11, 2)], 8))
        self.assertEqual(json.loads(first)["stops"], [["R", "0", "A", "semaine", 16, 9, 60, 120, 11, 0]])


if __name__ == "__main__":
    unittest.main()
