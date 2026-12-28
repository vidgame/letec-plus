"""Displayed name of the app: defined once per server, and the same everywhere."""
import contextlib
import json
import os
import re
import runpy
import tempfile
import unittest
from pathlib import Path

from server import APP_NAME, test_server

SERVER = Path(__file__).resolve().parent


class AppNameTest(unittest.TestCase):
    setUp = test_server.RelayIntegrationTest.setUp
    fetch = test_server.RelayIntegrationTest.fetch
    request = test_server.RelayIntegrationTest.request
    admin_headers = test_server.RelayIntegrationTest.admin_headers

    def test_admin_page_and_password_prompt(self):
        self.assertTrue(APP_NAME.isascii(), "sent in an HTTP header")
        self.assertEqual(self.request("/admin")[1]["WWW-Authenticate"], f'Basic realm="{APP_NAME}", charset="UTF-8"')
        page = self.request("/admin", headers=self.admin_headers())[2].decode()
        self.assertIn(f"<title>Administration · {APP_NAME}</title>", page)
        self.assertIn(f"<h1>Administration {APP_NAME}</h1>", page)

    def test_timetable_page_credits_letec_and_names_the_app(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.chdir(folder):
            manifest = Path("publication/schedule/v2/manifest.json")
            manifest.parent.mkdir(parents=True)
            manifest.write_text(json.dumps({"published": "2026-12-05"}), encoding="utf-8")
            runpy.run_path(os.fspath(SERVER / "github-pages/attribution.py"))
            page = Path("publication/index.html").read_text(encoding="utf-8")
        self.assertIn(f"<title>Horaires TEC pour {APP_NAME}</title>", page)
        self.assertIn(f"modifiées par {APP_NAME} (", page)
        self.assertIn("Source : LETEC – Open Data – 05/12/2026.", page)
        self.assertIn(f"{APP_NAME} est un projet indépendant et non officiel, sans lien avec LETEC (TEC)", page)

    def test_the_worker_uses_the_same_name(self):
        source = (SERVER / "cloudflare/dashboard.mjs").read_text(encoding="utf-8")
        self.assertEqual(re.findall(r'^export const APP_NAME = "(.*)";$', source, re.M), [APP_NAME])
