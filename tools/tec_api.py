"""Local GTFS-RT relay for Android Studio. The API key is only read by this process."""

import argparse
from dataclasses import dataclass
from email.utils import parsedate_to_datetime
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import math
import os
from pathlib import Path
import re
import sys
from threading import Lock
from time import monotonic, time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


ADDRESS = "127.0.0.1"
PORT = 8765
UPSTREAM = "https://api-management-opendata-production.azure-api.net/api/gtfs/feed/tec/rt"
FEEDS = {"/vehicle-position": 2 * 1024**2, "/trip-update": 8 * 1024**2}
CACHE_SECONDS = 30


def secret_path():
    local_data = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / ".local" / "share"))
    path = (local_data / "LetecPlus" / "api.local").resolve()
    repo = Path(__file__).resolve().parents[1]
    if path.is_relative_to(repo):
        raise ValueError("Le fichier de clé doit rester hors du dépôt.")
    return path


def initialize(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return
    with os.fdopen(descriptor, "w", encoding="utf-8") as target:
        target.write("# Colle ta clé d’abonnement Belgian Mobility après le signe =.\nBMC_API_KEY=\n")


def read_key(path):
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        name, separator, value = line.partition("=")
        if separator and name.strip() == "BMC_API_KEY":
            key = value.strip()
            if re.fullmatch(r"[A-Za-z0-9_-]+", key):
                return key
            break
    raise ValueError(f"Renseigne BMC_API_KEY dans {path} avant de lancer le relais.")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(frozen=True)
class Reply:
    status: int
    body: bytes = b""
    etag: str | None = None
    retry_after: int | None = None


def retry_seconds(value):
    if value:
        try:
            return max(CACHE_SECONDS, int(value))
        except ValueError:
            try:
                return max(CACHE_SECONDS, math.ceil(parsedate_to_datetime(value).timestamp() - time()))
            except (ValueError, TypeError, OverflowError):
                pass
    return 900


class Relay:
    def __init__(self, key):
        self.key = key
        self.opener = build_opener(ProxyHandler({}), NoRedirect())
        self.cache = {}
        self.blocked_until = 0.0
        self.lock = Lock()

    def get(self, path):
        with self.lock:
            now = monotonic()
            expires, previous = self.cache.get(path, (0, None))
            if previous is not None and now < expires:
                return previous
            if now < self.blocked_until:
                return Reply(429, retry_after=math.ceil(self.blocked_until - now))

            reply = self.fetch(path, previous)
            self.cache[path] = (monotonic() + CACHE_SECONDS, reply)
            return reply

    def fetch(self, path, previous):
        headers = {"Accept": "application/protobuf", "Ocp-Apim-Subscription-Key": self.key}
        if previous and previous.etag:
            headers["If-None-Match"] = previous.etag
        request = Request(f"{UPSTREAM}{path}?format=protobuf", headers=headers)
        try:
            with self.opener.open(request, timeout=8) as response:
                content_type = response.headers.get_content_type()
                if content_type not in ("application/protobuf", "application/x-protobuf", "application/octet-stream"):
                    return Reply(502)
                body = response.read(FEEDS[path] + 1)
                if not body or len(body) > FEEDS[path]:
                    return Reply(502)
                return Reply(200, body, response.headers.get("ETag"))
        except HTTPError as error:
            with error:
                if error.code == 304 and previous and previous.status == 200:
                    return previous
                if error.code == 429:
                    seconds = retry_seconds(error.headers.get("Retry-After"))
                    self.blocked_until = monotonic() + seconds
                    return Reply(429, retry_after=seconds)
                print(f"Belgian Mobility a répondu HTTP {error.code} pour {path}.", file=sys.stderr)
                return Reply(502)
        except (OSError, HTTPException):
            print(f"Belgian Mobility est inaccessible pour {path}.", file=sys.stderr)
            return Reply(502)


def handler_for(relay):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = urlsplit(self.path).path
            if self.headers.get("Host") != f"{ADDRESS}:{PORT}" or path not in FEEDS:
                self.send_error(404)
                return
            reply = relay.get(path)
            unchanged = reply.status == 200 and reply.etag and self.headers.get("If-None-Match") == reply.etag
            body = b"" if unchanged else reply.body
            self.send_response(304 if unchanged else reply.status)
            if reply.etag:
                self.send_header("ETag", reply.etag)
            if reply.retry_after is not None:
                self.send_header("Retry-After", str(reply.retry_after))
            self.send_header("Content-Type", "application/protobuf")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def log_message(self, *args):
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init", action="store_true", help="créer le fichier local si nécessaire")
    options = parser.parse_args()
    try:
        path = secret_path()
        initialize(path)
        if options.init:
            print(path)
            return 0
        relay = Relay(read_key(path))
        with ThreadingHTTPServer((ADDRESS, PORT), handler_for(relay)) as server:
            print(f"Relais TEC prêt sur http://{ADDRESS}:{PORT}.", flush=True)
            server.serve_forever()
    except ValueError as error:
        print(error, file=sys.stderr)
        return 1
    except OSError:
        print("Impossible d’ouvrir le fichier local ou le port 8765.", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
