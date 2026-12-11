import base64
import gzip
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPResponse
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Lock
from types import SimpleNamespace
import unittest

from server.main import RelayHandler, RelayState, UpstreamResponse


POSITIONS = "/v1/tec/vehicle-position"
TRIPS = "/v1/tec/trip-update"
PASSWORD = "local-admin-password"
INITIAL_KEY = "fake-initial-bmc-key"
NEW_KEY = "fake-rotated-bmc-key"


class MemorySocket:
    """Run the HTTP parser and serializer without opening a network connection."""

    def __init__(self, incoming):
        self.incoming = incoming
        self.outgoing = BytesIO()

    def settimeout(self, timeout):
        pass

    def makefile(self, mode, buffering=-1):
        return BytesIO(self.incoming)

    def sendall(self, data):
        self.outgoing.write(data)


class RelayIntegrationTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.config_path = Path(directory) / "settings.json"
        self.upstream_calls = []
        self.upstream_responses = {}
        self.upstream_lock = Lock()
        self.release_upstream = Event()
        self.release_upstream.set()
        self.upstream_started = Event()
        self.state = RelayState(self.config_path, PASSWORD, INITIAL_KEY, fetch=self.fetch)
        self.server = SimpleNamespace(state=self.state)

    def fetch(self, endpoint, api_key):
        with self.upstream_lock:
            self.upstream_calls.append((endpoint, api_key))
        self.upstream_started.set()
        if not self.release_upstream.wait(5):
            raise TimeoutError("Test upstream was held open for too long")
        default = UpstreamResponse(200, f"test feed {endpoint}".encode())
        return self.upstream_responses.get((endpoint, api_key), default)

    def request(self, path, *, method="GET", headers=None, body=b""):
        headers = {"Host": "localhost", **(headers or {})}
        if body:
            headers["Content-Length"] = str(len(body))
        request = f"{method} {path} HTTP/1.1\r\n"
        request += "".join(f"{name}: {value}\r\n" for name, value in headers.items())
        socket = MemorySocket((request + "\r\n").encode("ascii") + body)
        RelayHandler(socket, ("127.0.0.1", 0), self.server)
        with HTTPResponse(MemorySocket(socket.outgoing.getvalue())) as response:
            response.begin()
            return response.status, response.headers, response.read()

    def admin_headers(self):
        token = base64.b64encode(f"admin:{PASSWORD}".encode()).decode()
        return {"Authorization": f"Basic {token}"}

    def update_settings(self, *, csrf=True, **changes):
        headers = self.admin_headers() | {"Content-Type": "application/json"}
        if csrf:
            headers["X-Letec-Admin"] = "1"
        body = json.dumps({"provider": "bmc", "changes": changes}).encode()
        return self.request("/admin/settings", method="POST", headers=headers, body=body)

    def test_cached_feed_supports_conditional_requests(self):
        status, headers, body = self.request(POSITIONS)
        self.assertEqual(status, 200)
        self.assertEqual(body, b"test feed vehicle-position")
        self.assertEqual(headers["X-Letec-Source"], "subscription")
        self.assertTrue(headers["ETag"])

        status, _, body = self.request(POSITIONS, headers={"If-None-Match": headers["ETag"]})
        self.assertEqual((status, body), (304, b""))
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_only_browsers_get_gzip_and_the_app_response_is_unchanged(self):
        feed = b"vehicle entity; " * 2000
        self.upstream_responses[("vehicle-position", INITIAL_KEY)] = UpstreamResponse(200, feed)
        # The Android app: HttpURLConnection always offers gzip, but never sends Origin.
        app = {"Accept": "application/protobuf", "Accept-Encoding": "gzip", "Cache-Control": "no-cache"}
        status, headers, body = self.request(POSITIONS, headers=app)
        self.assertEqual((status, body), (200, feed))
        self.assertEqual(sorted(headers), sorted([
            "Server", "Date", "Cache-Control", "X-Content-Type-Options", "Content-Length", "Content-Type", "ETag",
            "X-Letec-Source"]))  # no CORS headers either: only requests with Origin get them
        self.assertIsNone(self.server.state.cache["vehicle-position"][1].compressed)  # nothing compressed for it

        browser = {"Origin": "https://example.org", "Accept-Encoding": "gzip, deflate, br"}
        status, headers, body = self.request(POSITIONS, headers=browser)
        self.assertEqual(status, 200)
        self.assertEqual((headers["Content-Encoding"], headers["Vary"]), ("gzip", "Origin, Accept-Encoding"))
        self.assertLess(len(body), len(feed) // 4)
        self.assertEqual(gzip.decompress(body), feed)
        # The gzip copy is another representation: its own ETag, which still validates the cached feed.
        plain_etag = self.request(POSITIONS, headers=app)[1]["ETag"]
        self.assertNotEqual(headers["ETag"], plain_etag)
        self.assertEqual(self.request(POSITIONS, headers={**browser, "If-None-Match": headers["ETag"]})[0], 304)

        for refused in (None, "identity", "gzip;q=0, identity"):
            plain = {"Origin": "https://example.org", **({"Accept-Encoding": refused} if refused else {})}
            status, headers, body = self.request(POSITIONS, headers=plain)
            self.assertEqual((status, body), (200, feed))
            self.assertNotIn("Content-Encoding", headers)
        # The app still gets the plain feed after browsers got gzip, and it all came from one upstream call.
        self.assertEqual(self.request(POSITIONS, headers=app)[2], feed)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_feeds_allow_cross_origin_reads_but_admin_does_not(self):
        status, headers, _ = self.request(POSITIONS, headers={"Origin": "https://example.org"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        self.assertIn("Retry-After", headers["Access-Control-Expose-Headers"])

        status, headers, _ = self.request(POSITIONS, method="OPTIONS", headers={
            "Origin": "https://example.org", "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "if-none-match"})
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        self.assertIn("If-None-Match", headers["Access-Control-Allow-Headers"])

        self.assertNotIn("Access-Control-Allow-Origin", self.request("/admin")[1])
        self.assertEqual(self.request("/admin", method="OPTIONS")[0], 404)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_routes_ignore_the_query_string(self):
        self.assertEqual(self.request(POSITIONS + "?format=protobuf")[0], 200)
        self.assertEqual(self.request("/healthz?probe=1")[0], 200)
        self.assertEqual(self.request("/admin?x=1")[0], 401)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_alert_cache_duration_is_a_setting(self):
        status, _, _ = self.update_settings(alert_cache_seconds=0, min_interval_seconds=0, max_calls_per_minute=600)
        self.assertEqual(status, 200)
        self.assertEqual(self.request("/v1/tec/alert")[0], 200)
        self.assertEqual(self.request("/v1/tec/alert")[0], 200)
        self.assertEqual([endpoint for endpoint, _ in self.upstream_calls], ["alert", "alert"])
        self.assertEqual(json.loads(self.config_path.read_text())["alert_cache_seconds"], 0)

        # With a longer duration the last alert response is served again without a new upstream call.
        self.update_settings(alert_cache_seconds=600)
        self.assertEqual(self.request("/v1/tec/alert")[0], 200)
        self.assertEqual(len(self.upstream_calls), 2)

    def test_simultaneous_cache_misses_share_one_upstream_request(self):
        status, _, _ = self.update_settings(cache_ttl_seconds=0)
        self.assertEqual(status, 200)
        self.release_upstream.clear()
        with ThreadPoolExecutor(max_workers=2) as pool:
            leader = pool.submit(self.request, POSITIONS)
            try:
                self.assertTrue(self.upstream_started.wait(5))
                pending = self.state.in_flight["vehicle-position"]
                follower_waiting = Event()
                wait_for_result = pending.done.wait

                def track_follower(timeout=None):
                    follower_waiting.set()
                    return wait_for_result(timeout)

                pending.done.wait = track_follower
                follower = pool.submit(self.request, POSITIONS)
                self.assertTrue(follower_waiting.wait(5))
            finally:
                self.release_upstream.set()
            for result in (leader, follower):
                status, _, body = result.result(timeout=7)
                self.assertEqual((status, body), (200, b"test feed vehicle-position"))
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_rate_limit_applies_across_feeds_and_preserves_cache(self):
        status, _, _ = self.update_settings(min_interval_seconds=0, max_calls_per_minute=1)
        self.assertEqual(status, 200)
        self.assertEqual(self.request(POSITIONS)[0], 200)

        status, headers, _ = self.request(TRIPS)
        self.assertEqual(status, 429)
        self.assertGreaterEqual(int(headers["Retry-After"]), 1)
        self.assertEqual(self.request(POSITIONS)[0], 200)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_quota_response_switches_to_public_and_honors_shared_backoff(self):
        status, _, _ = self.update_settings(min_interval_seconds=0)
        self.assertEqual(status, 200)
        self.upstream_responses[("vehicle-position", INITIAL_KEY)] = UpstreamResponse(403, retry_after="120")
        self.upstream_responses[("trip-update", "")] = UpstreamResponse(429, retry_after="60")

        self.assertEqual(self.request(POSITIONS)[0], 429)
        status, headers, _ = self.request(TRIPS)
        self.assertEqual(status, 429)
        self.assertEqual(headers["Retry-After"], "60")
        status, headers, _ = self.request(POSITIONS)
        self.assertEqual(status, 429)
        self.assertGreaterEqual(int(headers["Retry-After"]), 1)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY), ("trip-update", "")])

    def test_minimum_interval_applies_across_feeds(self):
        status, _, _ = self.update_settings(min_interval_seconds=120, max_calls_per_minute=600)
        self.assertEqual(status, 200)
        self.assertEqual(self.request(POSITIONS)[0], 200)

        status, headers, _ = self.request(TRIPS)
        self.assertEqual(status, 429)
        self.assertGreater(int(headers["Retry-After"]), 60)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_admin_requires_authentication_and_csrf_header(self):
        status, headers, _ = self.request("/admin")
        self.assertEqual(status, 401)
        self.assertTrue(headers["WWW-Authenticate"].startswith("Basic "))
        status, _, _ = self.request("/admin", headers={"Authorization": "Basic invalid"})
        self.assertEqual(status, 401)
        status, _, _ = self.update_settings(csrf=False, api_key=NEW_KEY)
        self.assertEqual(status, 403)

        self.assertEqual(self.request(POSITIONS)[0], 200)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY)])

    def test_admin_rotation_persists_and_never_returns_key(self):
        status, _, _ = self.update_settings(min_interval_seconds=0)
        self.assertEqual(status, 200)
        self.assertEqual(self.request(POSITIONS)[0], 200)

        status, _, body = self.update_settings(api_key=NEW_KEY, max_calls_per_minute=9)
        self.assertEqual(status, 200)
        self.assertNotIn(NEW_KEY.encode(), body)
        status, _, body = self.request("/admin", headers=self.admin_headers())
        self.assertEqual(status, 200)
        self.assertNotIn(NEW_KEY.encode(), body)
        self.assertNotIn(INITIAL_KEY.encode(), body)
        self.assertEqual(self.request(POSITIONS)[0], 200)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY), ("vehicle-position", NEW_KEY)])

        reloaded = RelayState(self.config_path, PASSWORD, INITIAL_KEY, fetch=self.fetch)
        policy = reloaded.get_admin_snapshot()["providers"]["bmc"]
        self.assertEqual(policy["max_calls_per_minute"], 9)
        self.assertTrue(policy["key_configured"])
        self.assertEqual(reloaded.get_feed("vehicle-position").status, 200)
        self.assertEqual(self.upstream_calls[-1], ("vehicle-position", NEW_KEY))

        status, _, _ = self.update_settings(api_key="")
        self.assertEqual(status, 200)
        status, headers, _ = self.request(POSITIONS)
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-Letec-Source"], "public")
        self.assertEqual(self.upstream_calls[-1], ("vehicle-position", ""))

        reloaded = RelayState(self.config_path, PASSWORD, INITIAL_KEY, fetch=self.fetch)
        self.assertFalse(reloaded.get_admin_snapshot()["providers"]["bmc"]["key_configured"])

    def test_rotation_discards_an_in_flight_response_using_old_key(self):
        status, _, _ = self.update_settings(min_interval_seconds=0)
        self.assertEqual(status, 200)
        self.release_upstream.clear()
        with ThreadPoolExecutor(max_workers=1) as pool:
            old_request = pool.submit(self.request, POSITIONS)
            try:
                self.assertTrue(self.upstream_started.wait(5))
                self.assertEqual(self.update_settings(api_key=NEW_KEY)[0], 200)
            finally:
                self.release_upstream.set()
            self.assertEqual(old_request.result(timeout=7)[0], 503)

        self.assertEqual(self.request(POSITIONS)[0], 200)
        self.assertEqual(self.request(POSITIONS)[0], 200)
        self.assertEqual(self.upstream_calls, [("vehicle-position", INITIAL_KEY), ("vehicle-position", NEW_KEY)])


if __name__ == "__main__":
    unittest.main()
