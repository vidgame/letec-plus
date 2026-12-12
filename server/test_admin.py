"""Administration page of the relay: authentication, routing, CSP and strict validation of settings."""
import base64
import json
import unittest

from server import test_server
from server.admin import authorized
from server.main import checked_settings


class AuthorizedTest(unittest.TestCase):
    def header(self, credential):
        return "Basic " + base64.b64encode(credential.encode()).decode()

    def test_only_the_admin_user_with_the_exact_password(self):
        self.assertTrue(authorized(self.header("admin:secret"), "secret"))
        self.assertTrue(authorized("basic " + self.header("admin:secret")[6:], "secret"), "scheme is case-insensitive")
        self.assertFalse(authorized(self.header("admin:secret "), "secret"))
        self.assertFalse(authorized(self.header("root:secret"), "secret"))
        self.assertFalse(authorized(self.header("admin:Secret"), "secret"))
        self.assertFalse(authorized(self.header("admin:"), "secret"))

    def test_malformed_headers_are_refused(self):
        for header in ("", "Basic", "Basic !!!", "Bearer " + base64.b64encode(b"admin:secret").decode(), "Basic YWRtaW46c2VjcmV0=="):
            self.assertFalse(authorized(header, "secret"), header)

    def test_non_ascii_password(self):
        self.assertTrue(authorized(self.header("admin:mot-de-passe-é"), "mot-de-passe-é"))


class CheckedSettingsTest(unittest.TestCase):
    def test_bounds_and_types(self):
        valid = [{"enabled": False}, {"min_interval_seconds": 0}, {"cache_ttl_seconds": 86400},
                 {"max_calls_per_minute": 1}, {"max_calls_per_minute": 600}, {"api_key": ""}, {"api_key": "a" * 512}]
        for changes in valid:
            self.assertEqual(checked_settings(changes), changes)
        invalid = [{"enabled": 1}, {"enabled": "true"}, {"min_interval_seconds": -1}, {"cache_ttl_seconds": 86401},
                   {"max_calls_per_minute": 0}, {"max_calls_per_minute": 601}, {"max_calls_per_minute": True},
                   {"alert_cache_seconds": 1.5}, {"api_key": "a" * 513}, {"api_key": "with space"},
                   {"api_key": "é"}, {"api_key": "line\nbreak"}, {"api_key": None}, {"unknown": 1}, []]
        for changes in invalid:
            with self.assertRaises(ValueError, msg=repr(changes)):
                checked_settings(changes)


class AdminRoutesTest(unittest.TestCase):
    # The memory-socket relay of test_server, without re-running its own tests: the class is reached through its
    # module, never imported here, so that unittest discovery does not collect it a second time from this file.
    setUp = test_server.RelayIntegrationTest.setUp
    fetch = test_server.RelayIntegrationTest.fetch
    request = test_server.RelayIntegrationTest.request
    admin_headers = test_server.RelayIntegrationTest.admin_headers

    def post_settings(self, body, *, content_type="application/json", extra=None):
        headers = self.admin_headers() | {"Content-Type": content_type, "X-Letec-Admin": "1"} | (extra or {})
        return self.request("/admin/settings", method="POST", headers=headers, body=body)

    def test_dashboard_has_a_nonce_based_policy_and_never_shows_the_key(self):
        status, headers, body = self.request("/admin", headers=self.admin_headers())
        self.assertEqual(status, 200)
        policy = headers["Content-Security-Policy"]
        nonce = policy.split("'nonce-")[1].split("'")[0]
        self.assertGreaterEqual(len(nonce), 24)
        self.assertIn(f'nonce="{nonce}"', body.decode())
        self.assertIn("frame-ancestors 'none'", policy)
        self.assertNotIn(test_server.INITIAL_KEY, body.decode())
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(headers["X-Frame-Options"], "DENY")
        second = self.request("/admin/", headers=self.admin_headers())[1]["Content-Security-Policy"]
        self.assertNotEqual(policy, second, "a new nonce for each page")

    def test_wrong_methods_and_unknown_pages(self):
        status, headers, _ = self.request("/admin", method="POST", headers=self.admin_headers())
        self.assertEqual((status, headers["Allow"]), (405, "GET"))
        status, headers, _ = self.request("/admin/settings", headers=self.admin_headers())
        self.assertEqual((status, headers["Allow"]), (405, "POST"))
        self.assertEqual(self.request("/admin/inconnu", headers=self.admin_headers())[0], 404)
        self.assertEqual(self.request("/admin/inconnu")[0], 401, "authentication before anything else")
        self.assertEqual(self.request("/administration")[0], 404, "not an admin page")

    def test_admin_is_disabled_without_a_password(self):
        self.state.admin_password = ""
        self.assertEqual(self.request("/admin", headers=self.admin_headers())[0], 404)
        self.assertEqual(self.post_settings(b'{"provider":"bmc","changes":{}}')[0], 404)

    def test_settings_body_is_strictly_checked(self):
        cases = [
            (b'{"provider":"bmc","changes":{"enabled":false}}', "text/plain", 415),
            (b"x" * 8193, "application/json", 413),
            (b"{pas du json", "application/json", 400),
            (b'[]', "application/json", 400),
            (b'{"provider":"bmc"}', "application/json", 400),
            (b'{"provider":"bmc","changes":{},"extra":1}', "application/json", 400),
            (b'{"provider":1,"changes":{}}', "application/json", 400),
            (b'{"provider":"autre","changes":{}}', "application/json", 400),
            (b'{"provider":"bmc","changes":[]}', "application/json", 400),
            (b'{"provider":"bmc","changes":{"max_calls_per_minute":0}}', "application/json", 400),
            (b'{"provider":"bmc","changes":{"inconnu":1}}', "application/json", 400),
        ]
        for body, content_type, expected in cases:
            self.assertEqual(self.post_settings(body, content_type=content_type)[0], expected, body[:60])
        self.assertEqual(self.state.settings["enabled"], True, "nothing was applied")
        self.assertFalse(self.config_path.exists(), "nothing was saved")

    def test_deeply_nested_json_is_refused_without_crashing(self):
        body = b'{"provider":"bmc","changes":' + b"[" * 4000 + b"]" * 4000 + b"}"
        self.assertLessEqual(len(body), 8192)
        self.assertEqual(self.post_settings(body)[0], 400)

    def test_valid_settings_are_saved_and_applied(self):
        status, _, body = self.post_settings(json.dumps({"provider": "bmc", "changes": {"cache_ttl_seconds": 45, "enabled": False}}).encode())
        self.assertEqual((status, json.loads(body)), (200, {"ok": True}))
        self.assertEqual(self.state.settings["cache_ttl_seconds"], 45)
        saved = json.loads(self.config_path.read_text(encoding="utf-8"))
        self.assertEqual((saved["cache_ttl_seconds"], saved["enabled"]), (45, False))

    def test_settings_need_the_csrf_header_even_when_authenticated(self):
        headers = self.admin_headers() | {"Content-Type": "application/json"}
        body = b'{"provider":"bmc","changes":{"enabled":false}}'
        self.assertEqual(self.request("/admin/settings", method="POST", headers=headers, body=body)[0], 403)
        self.assertEqual(self.post_settings(body, extra={"X-Letec-Admin": "true"})[0], 403)
        self.assertTrue(self.state.settings["enabled"])


if __name__ == "__main__":
    unittest.main()
