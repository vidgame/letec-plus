"""Relais HTTP pour les deux flux GTFS-RT de Belgian Mobility."""

import gzip
import hashlib
import http.client
import json
import math
import os
import re
import tempfile
import time
import urllib.error
import urllib.request
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
from threading import BoundedSemaphore, Event, Lock, Timer

from . import APP_NAME
from .admin import handle_admin


FEED_LIMITS = {"vehicle-position": 2 * 1024**2, "trip-update": 8 * 1024**2, "alert": 8 * 1024**2}
PUBLIC_HOST = "api-management-discovery-production.azure-api.net"
SUBSCRIPTION_HOST = "api-management-opendata-production.azure-api.net"
DEFAULT_SETTINGS = {
    "enabled": True,
    "min_interval_seconds": 5,
    "cache_ttl_seconds": 30,
    "alert_cache_seconds": 600,
    "max_calls_per_minute": 4,
    "api_key": "",
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(frozen=True)
class UpstreamResponse:
    status: int
    body: bytes = b""
    retry_after: str | None = None


def fetch_upstream(endpoint: str, api_key: str) -> UpstreamResponse:
    host = SUBSCRIPTION_HOST if api_key else PUBLIC_HOST
    headers = {"Accept": "application/protobuf", "Accept-Encoding": "identity"}
    if api_key:
        headers["bmc-partner-key"] = api_key
    request = urllib.request.Request(
        f"https://{host}/api/gtfs/feed/tec/rt/{endpoint}?format=protobuf", headers=headers
    )
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=8) as response:
            limit = FEED_LIMITS[endpoint]
            body = response.read(limit + 1)
            if response.status != 200 or not body or len(body) > limit:
                return UpstreamResponse(502)
            return UpstreamResponse(200, body)
    except urllib.error.HTTPError as error:
        with error:
            return UpstreamResponse(error.code, retry_after=error.headers.get("Retry-After"))
    except (OSError, http.client.HTTPException):
        return UpstreamResponse(502)


def retry_seconds(value: str | None) -> int | None:
    if not value:
        return None
    try:
        seconds = int(value)
    except ValueError:
        try:
            date = parsedate_to_datetime(value)
            if date.tzinfo is None:
                date = date.replace(tzinfo=timezone.utc)
            seconds = math.ceil((date - datetime.now(timezone.utc)).total_seconds())
        except (ValueError, TypeError, OverflowError):
            return None
    return min(86400, max(1, seconds))


def checked_settings(changes: dict) -> dict:
    if not isinstance(changes, dict) or changes.keys() - DEFAULT_SETTINGS.keys():
        raise ValueError("Paramètre inconnu")
    for name, value in changes.items():
        if name == "enabled":
            valid = type(value) is bool
        elif name == "api_key":
            valid = isinstance(value, str) and re.fullmatch(r"[!-~]{0,512}", value) is not None
        else:
            minimum, maximum = (1, 600) if name == "max_calls_per_minute" else (0, 86400)
            valid = type(value) is int and minimum <= value <= maximum
        if not valid:
            raise ValueError(f"Valeur invalide pour {name}")
    return changes


@dataclass(frozen=True)
class FeedResponse:
    status: int
    body: bytes = b""
    etag: str | None = None
    source: str | None = None
    retry_after: int | None = None
    # gzip copy, made on the first browser request (b"" when it would not be smaller); not part of the value.
    compressed: bytes | None = field(default=None, compare=False, repr=False)

    def gzipped(self):
        if self.compressed is None:
            packed = gzip.compress(self.body, compresslevel=6, mtime=0)
            object.__setattr__(self, "compressed", packed if len(packed) < len(self.body) else b"")
        return self.compressed


@dataclass
class InFlight:
    generation: int
    done: Event = field(default_factory=Event)
    result: FeedResponse = field(default_factory=lambda: FeedResponse(503, retry_after=1))


class RelayState:
    def __init__(self, config_path: Path, admin_password: str, initial_api_key: str = "", fetch=fetch_upstream):
        self.config_path = config_path
        self.admin_password = admin_password
        self.fetch = fetch
        self.lock = Lock()
        try:
            saved = json.loads(config_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            saved = {"api_key": initial_api_key}
        self.settings = DEFAULT_SETTINGS | checked_settings(saved)
        self.stats = dict.fromkeys(("upstream_calls", "cache_hits", "rate_limited", "upstream_errors"), 0)
        self.cache: dict[str, tuple[float, FeedResponse]] = {}
        self.in_flight: dict[str, InFlight] = {}
        self.generation = 0
        self.last_call = -math.inf
        self.calls = deque()
        self.public_calls = deque()
        self.subscription_retry_at = 0.0
        self.public_retry_at = 0.0
        self.feed_retry_at: dict[str, float] = {}

    def get_admin_snapshot(self) -> dict:
        with self.lock:
            public_settings = {key: value for key, value in self.settings.items() if key != "api_key"}
            return {"providers": {"bmc": public_settings | {
                "key_configured": bool(self.settings["api_key"]),
                "stats": self.stats.copy(),
            }}}

    def update_admin_settings(self, provider: str, changes: dict) -> None:
        if provider != "bmc":
            raise ValueError("Fournisseur inconnu")
        checked_settings(changes)
        with self.lock:
            settings = self.settings | changes
            self._save(settings)
            if settings["api_key"] != self.settings["api_key"]:
                self.subscription_retry_at = 0.0
                self.feed_retry_at.clear()
            if any(settings[name] != self.settings[name] for name in ("api_key", "enabled")):
                self.cache.clear()
                self.generation += 1
            self.settings = settings

    def _save(self, settings: dict) -> None:
        directory = self.config_path.parent
        directory.mkdir(parents=True, exist_ok=True)
        output = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False)
        temp_path = Path(output.name)
        try:
            with output:
                json.dump(settings, output, indent=2)
                output.flush()
                os.fsync(output.fileno())
            temp_path.replace(self.config_path)
        finally:
            temp_path.unlink(missing_ok=True)

    def _quota_delay(self, now: float, api_key: str) -> float:
        while self.calls and self.calls[0] <= now - 60:
            self.calls.popleft()
        cap = self.settings["max_calls_per_minute"]
        delay = self.last_call + self.settings["min_interval_seconds"] - now
        if len(self.calls) >= cap:
            delay = max(delay, self.calls[-cap] + 60 - now)
        if not api_key:
            while self.public_calls and self.public_calls[0] <= now - 86400:
                self.public_calls.popleft()
            if len(self.public_calls) >= 80:
                delay = max(delay, self.public_calls[0] + 86400 - now)
            delay = max(delay, self.public_retry_at - now)
        return delay

    def get_feed(self, endpoint: str) -> FeedResponse:
        with self.lock:
            now = time.monotonic()
            if not self.settings["enabled"]:
                return FeedResponse(503, retry_after=60)
            cached = self.cache.get(endpoint)
            ttl = self.settings["alert_cache_seconds" if endpoint == "alert" else "cache_ttl_seconds"]
            if cached and now - cached[0] < ttl:
                self.stats["cache_hits"] += 1
                return cached[1]
            pending = self.in_flight.get(endpoint)
            leader = pending is None or pending.generation != self.generation
            if leader:
                api_key = self.settings["api_key"] if now >= self.subscription_retry_at else ""
                delay = self._quota_delay(now, api_key)
                if not api_key and self.settings["api_key"]:
                    delay = min(delay, self.subscription_retry_at - now)
                if delay > 0:
                    self.stats["rate_limited"] += 1
                    return FeedResponse(429, retry_after=math.ceil(delay))
                endpoint_delay = self.feed_retry_at.get(endpoint, 0) - now
                if endpoint_delay > 0:
                    return FeedResponse(503, retry_after=math.ceil(endpoint_delay))
                self.last_call = now
                self.calls.append(now)
                if not api_key:
                    self.public_calls.append(now)
                self.stats["upstream_calls"] += 1
                pending = self.in_flight[endpoint] = InFlight(self.generation)
        if not leader:
            if pending.done.wait(timeout=10):
                with self.lock:
                    if pending.generation == self.generation:
                        return pending.result
            return FeedResponse(503, retry_after=1)
        try:
            upstream = self.fetch(endpoint, api_key)
            with self.lock:
                if pending.generation == self.generation:
                    pending.result = self._record_result(endpoint, api_key, upstream)
                return pending.result
        finally:
            with self.lock:
                if self.in_flight.get(endpoint) is pending:
                    del self.in_flight[endpoint]
                pending.done.set()

    def _record_result(self, endpoint: str, api_key: str, upstream: UpstreamResponse) -> FeedResponse:
        now = time.monotonic()
        if upstream.status == 200:
            digest = hashlib.sha256(upstream.body).hexdigest()
            result = FeedResponse(200, upstream.body, f'"{digest}"', "subscription" if api_key else "public")
            self.cache[endpoint] = (now, result)
            return result
        self.stats["upstream_errors"] += 1
        retry = retry_seconds(upstream.retry_after)
        if api_key and (upstream.status == 429 or (upstream.status == 403 and retry is not None)):
            self.subscription_retry_at = max(self.subscription_retry_at, now + (retry or 900))
            wait = max(1, math.ceil(min(self._quota_delay(now, ""), self.subscription_retry_at - now)))
            return FeedResponse(429, retry_after=wait)
        if not api_key and upstream.status in (403, 429):
            wait = retry or 900
            self.public_retry_at = max(self.public_retry_at, now + wait)
            if self.settings["api_key"] and self.subscription_retry_at > now:
                wait = min(wait, math.ceil(self.subscription_retry_at - now))
            return FeedResponse(429, retry_after=wait)
        wait = retry or 15
        self.feed_retry_at[endpoint] = now + wait
        return FeedResponse(503, retry_after=wait)


class RelayHandler(BaseHTTPRequestHandler):
    # Whole-connection limit: the socket timeout only bounds each read, so a client sending one byte at a time
    # could otherwise hold one of the server's 32 slots indefinitely.
    CONNECTION_SECONDS = 60

    def setup(self):
        self.request.settimeout(15)
        self._deadline = Timer(self.CONNECTION_SECONDS, self._expire)
        self._deadline.daemon = True
        self._deadline.start()
        super().setup()

    def finish(self):
        try:
            super().finish()
        finally:
            self._deadline.cancel()

    def _expire(self):
        try:
            self.request.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def _route(self):
        # Like the Cloudflare Worker, routes ignore the query string.
        return self.path.split("?", 1)[0]

    def log_message(self, format, *args):
        # Les chemins et en-têtes fournis par le client ne sont pas journalisés.
        pass

    def do_GET(self):
        path = self._route()
        if path == "/healthz":
            self._send(200, b"ok\n")
            return
        prefix = "/v1/tec/"
        endpoint = path.removeprefix(prefix)
        if path.startswith(prefix) and endpoint in FEED_LIMITS:
            result = self.server.state.get_feed(endpoint)
            if result.status != 200:
                self._send(result.status, b"Flux TEC indisponible\n", result.retry_after, cors="Origin" in self.headers)
                return
            validators = self.headers.get("If-None-Match", "").split(",")
            # The gzip copy has its own ETag (a different representation); either one validates the cached body.
            unchanged = any(tag.strip().removeprefix("W/") in (result.etag, gzip_etag(result.etag), "*")
                            for tag in validators)
            # Only web browsers get gzip: they always send Origin, the Android app never does. Without Origin the
            # response is exactly what it was before gzip existed, and nothing is compressed for it.
            browser = "Origin" in self.headers
            packed = (browser and not unchanged and accepts_gzip(self.headers.get("Accept-Encoding"))
                      and result.gzipped()) or b""
            self._send(304 if unchanged else 200, b"" if unchanged else packed or result.body, feed=result, cors=browser,
                       encoding="gzip" if packed else None, browser=browser)
            return
        if not handle_admin(self, self.server.state, path):
            self._send(404, b"Introuvable\n")

    def do_OPTIONS(self):
        # CORS preflight for the public feeds only (a browser sends one when it adds If-None-Match itself).
        path = self._route()
        if path.startswith("/v1/tec/") and path.removeprefix("/v1/tec/") in FEED_LIMITS:
            self.send_response(204)
            self._cors_headers()
            self.send_header("Access-Control-Allow-Methods", "GET")
            self.send_header("Access-Control-Allow-Headers", "If-None-Match")
            self.send_header("Access-Control-Max-Age", "86400")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._send(404, b"Introuvable\n")

    def _cors_headers(self):
        # The feeds are public and read-only: any site (the app's website included) may read them. /admin never
        # gets these headers.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "ETag, Retry-After, X-Letec-Source")

    def do_POST(self):
        if not handle_admin(self, self.server.state, self._route()):
            self._send(404, b"Introuvable\n")

    def _send(self, status, body, retry_after=None, feed=None, cors=False, encoding=None, browser=False):
        self.send_response(status)
        if cors:
            self._cors_headers()
        self.send_header("Cache-Control", "no-store" if feed is None else "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        if status != 304:
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Type", "text/plain; charset=utf-8" if feed is None else "application/protobuf")
        if feed is not None:
            if browser:
                self.send_header("Vary", "Origin, Accept-Encoding")
            if encoding:
                self.send_header("Content-Encoding", encoding)
            self.send_header("ETag", gzip_etag(feed.etag) if encoding == "gzip" else feed.etag)
            self.send_header("X-Letec-Source", feed.source)
        if retry_after is not None:
            self.send_header("Retry-After", str(retry_after))
        self.end_headers()
        if body:
            self.wfile.write(body)


def gzip_etag(etag):
    """ETag of the gzip copy: the feed's own ETag with a "-gz" suffix inside the quotes."""
    if not etag:
        return etag
    return etag[:-1] + '-gz"' if etag.endswith('"') else etag + "-gz"


def accepts_gzip(header):
    """True when Accept-Encoding lists gzip (or *) without refusing it with q=0."""
    for part in (header or "").lower().split(","):
        coding, *params = [x.strip() for x in part.split(";")]
        if coding in ("gzip", "*") and not any(re.fullmatch(r"q=0(\.0*)?", p) for p in params):
            return True
    return False


class RelayServer(ThreadingHTTPServer):
    def __init__(self, address, state):
        self.state = state
        self.slots = BoundedSemaphore(32)
        super().__init__(address, RelayHandler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        print("Erreur de traitement HTTP", flush=True)


def create_server(address, state: RelayState) -> ThreadingHTTPServer:
    return RelayServer(address, state)


def main() -> None:
    password = os.environ.get("LETEC_ADMIN_PASSWORD", "")
    if len(password) < 16:
        raise SystemExit("Définis LETEC_ADMIN_PASSWORD avec au moins 16 caractères.")
    path = Path(os.environ.get("LETEC_CONFIG_PATH", "server/data/settings.json"))
    try:
        state = RelayState(path, password, os.environ.get("BMC_API_KEY", ""))
    except (OSError, ValueError):
        raise SystemExit("Configuration du relais illisible ou invalide.") from None
    address = (os.environ.get("HOST", "127.0.0.1"), int(os.environ.get("PORT", "8080")))
    with create_server(address, state) as server:
        print(f"Relais {APP_NAME} en écoute sur {address[0]}:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
