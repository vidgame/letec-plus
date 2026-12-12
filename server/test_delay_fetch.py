"""Delay history: retries, credentials and paging against the relay, all without network access."""
from datetime import date
import io
import json
import os
import unittest
from unittest import mock
from urllib.error import HTTPError, URLError

from server import delay_stats


class FakeResponse:
    def __init__(self, body: bytes, headers=None):
        self.body, self.headers = body, headers or {}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self):
        return self.body


def http_error(code):
    return HTTPError("https://relay/x", code, "error", {}, io.BytesIO(b""))


class ReadRetryTest(unittest.TestCase):
    def setUp(self):
        self.sleeps = []
        self.enterContext(mock.patch.object(delay_stats.clock, "sleep", self.sleeps.append))

    def run_with(self, outcomes, attempts=4):
        calls = iter(outcomes)

        def urlopen(request, timeout):
            outcome = next(calls)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        with mock.patch.object(delay_stats, "urlopen", urlopen):
            return delay_stats._read(delay_stats.Request("https://relay/x"), attempts)

    def test_server_errors_and_network_errors_are_retried_with_backoff(self):
        body, _ = self.run_with([http_error(502), URLError("reset"), FakeResponse(b"ok")])
        self.assertEqual(body, b"ok")
        self.assertEqual(self.sleeps, [5, 10])

    def test_client_errors_are_not_retried(self):
        with self.assertRaises(HTTPError) as caught:
            self.run_with([http_error(403)])
        self.assertEqual(caught.exception.code, 403)
        self.assertEqual(self.sleeps, [])

    def test_the_last_failure_is_raised(self):
        with self.assertRaises(HTTPError):
            self.run_with([http_error(500)] * 4)
        self.assertEqual(self.sleeps, [5, 10, 20])
        with self.assertRaises(URLError):
            self.run_with([URLError("down")] * 2, attempts=2)


class CredentialsTest(unittest.TestCase):
    def test_static_token_first(self):
        env = {"LETEC_HISTORY_TOKEN": "abc", "ACTIONS_ID_TOKEN_REQUEST_URL": "https://gh/token?x=1"}
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(delay_stats.history_credentials()(), "Bearer abc")

    def test_no_credential(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(delay_stats.history_credentials())
            self.assertIsNone(delay_stats.github_oidc_token())

    def test_github_oidc_token_is_requested_for_each_call(self):
        env = {"ACTIONS_ID_TOKEN_REQUEST_URL": "https://gh/token?x=1", "ACTIONS_ID_TOKEN_REQUEST_TOKEN": "runner"}
        seen = []

        def read(request):
            seen.append((request.full_url, request.get_header("Authorization")))
            return json.dumps({"value": f"jwt{len(seen)}"}).encode(), {}

        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(delay_stats, "_read", read):
            authorization = delay_stats.history_credentials()
            self.assertEqual(authorization(), "Bearer jwt1")
            self.assertEqual(authorization(), "Bearer jwt2")
        self.assertTrue(seen[0][0].startswith("https://gh/token?x=1&audience="))
        self.assertEqual(seen[0][1], "Bearer runner")


class FetchHistoryTest(unittest.TestCase):
    def test_follows_the_next_cursor_until_the_last_page(self):
        pages = [
            (b'{"t":1}\n{"t":2}\n', {"X-Letec-Next": "k 2&x"}),
            (b'\n{"t":3}\n', {"X-Letec-Next": ""}),
        ]
        urls = []

        def read(request):
            urls.append(request.full_url)
            self.assertEqual(request.get_header("Authorization"), "Bearer t")
            return pages[len(urls) - 1]

        with mock.patch.object(delay_stats, "_read", read):
            rows = list(delay_stats.fetch_history("https://relay/", lambda: "Bearer t", since="20261201"))
        self.assertEqual(rows, [{"t": 1}, {"t": 2}, {"t": 3}])
        self.assertEqual(urls, ["https://relay/history/trips?since=20261201",
                                "https://relay/history/trips?since=20261201&after=k%202%26x"])

    def test_stops_on_an_empty_page_even_with_a_cursor(self):
        calls = []

        def read(request):
            calls.append(request)
            return b"", {"X-Letec-Next": "again"}

        with mock.patch.object(delay_stats, "_read", read):
            self.assertEqual(list(delay_stats.fetch_history("https://relay", lambda: "x")), [])
        self.assertEqual(len(calls), 1)


class HelpersTest(unittest.TestCase):
    def test_gtfs_seconds(self):
        self.assertIsNone(delay_stats.gtfs_seconds(""))
        self.assertEqual(delay_stats.gtfs_seconds("00:00:00"), 0)
        self.assertEqual(delay_stats.gtfs_seconds(" 25:01:02 "), 90062)

    def test_service_day_start_on_daylight_saving_days(self):
        spring = delay_stats.service_day_start(date(2026, 3, 29))
        autumn = delay_stats.service_day_start(date(2026, 10, 25))
        brussels = delay_stats.TIMEZONE
        self.assertEqual(spring.astimezone(brussels).isoformat(), "2026-03-28T23:00:00+01:00", "noon minus 12 h, not midnight")
        self.assertEqual(autumn.astimezone(brussels).isoformat(), "2026-10-25T01:00:00+02:00")
        ordinary = delay_stats.service_day_start(date(2026, 6, 15))
        self.assertEqual(ordinary.astimezone(brussels).isoformat(), "2026-06-15T00:00:00+02:00")
        # A bus at 08:00 on the spring-forward day: 06:00 UTC, as in the web app (epochOf).
        self.assertEqual((spring + delay_stats.timedelta(hours=8)).astimezone(delay_stats.timezone.utc).hour, 6)

    def test_quantile_summary_and_slots(self):
        self.assertEqual(delay_stats.quantile([5, 1, 3], 0.0), 1)
        self.assertEqual(delay_stats.quantile([5, 1, 3], 0.99), 5)
        self.assertEqual(delay_stats.quantile([7], 0.8), 7)
        count, median, p80, late = delay_stats.summarize([0, 60, 120, 600, 900])
        self.assertEqual((count, median, p80), (5, 120, 900))
        self.assertTrue(0 <= late <= 100)
        self.assertEqual(delay_stats.slot(0), 0)
        self.assertEqual(delay_stats.slot(delay_stats.SLOT_SECONDS - 1), 0)
        self.assertEqual(delay_stats.slot(25 * 3600), 50)

    def test_day_types_with_holidays(self):
        calendar = {"public_holidays": {date(2026, 12, 25)}, "school_holidays": [(date(2026, 12, 21), date(2027, 1, 3))]}
        self.assertEqual(delay_stats.day_type(date(2026, 12, 25), calendar), "dimanche", "public holiday on a Friday")
        self.assertEqual(delay_stats.day_type(date(2026, 12, 22), calendar), "vacances")
        self.assertEqual(delay_stats.day_type(date(2026, 12, 26), calendar), "samedi", "Saturday wins over holidays")
        self.assertEqual(delay_stats.day_type(date(2027, 1, 4), calendar), "semaine")

    def test_load_calendar(self):
        self.assertEqual(delay_stats.load_calendar(None), {"public_holidays": set(), "school_holidays": []})
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "c.json"
            path.write_text(json.dumps({"public_holidays": ["2026-12-25"], "school_holidays": [["2026-12-21", "2027-01-03"]]}), encoding="utf-8")
            calendar = delay_stats.load_calendar(path)
        self.assertEqual(calendar["public_holidays"], {date(2026, 12, 25)})
        self.assertEqual(calendar["school_holidays"], [(date(2026, 12, 21), date(2027, 1, 3))])

    def test_history_files_plain_text(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "h.ndjson"
            delay_stats.write_history_file(path, [{"a": "é"}, {"b": [1]}])
            self.assertIn("é", path.read_text(encoding="utf-8"))
            self.assertEqual(delay_stats.read_history_file(path), [{"a": "é"}, {"b": [1]}])


if __name__ == "__main__":
    unittest.main()
