"""Publish compressible, reusable GTFS blocks from the official TEC archive."""

import argparse
from contextlib import closing
import csv
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache
import hashlib
from io import BufferedWriter, BytesIO
from itertools import groupby
import json
import lzma
import math
import os
import re
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from server import schedule_v2


STATIC_URL = "https://opendata-discovery-gtfs-static.api.production.belgianmobility.io/api/gtfs/feed/tec/static"
MAX_ARCHIVE = 256 * 1024**2
MAX_BLOCK = 32 * 1024**2
MAX_TABLES = 2 * 1024**3
MAX_LINE = 1024**2

# Keep all rows of a trip or shape together. A stable bucket assignment
# avoids replacing subsequent blocks when a trip is added or removed.
TABLES = {
    "routes.txt": ("route_id", None, 1),
    "stops.txt": ("stop_id", None, 16),
    "trips.txt": ("trip_id", None, 128),
    "stop_times.txt": ("trip_id", "stop_sequence", 1024),
    "shapes.txt": ("shape_id", "shape_pt_sequence", 256),
    "calendar.txt": ("service_id", None, 8),
    "calendar_dates.txt": ("service_id", "date", 64),
}
# Trips and their stop times are grouped by service first: TEC drops every trip of a service once it ends, so an
# expired service removes whole blocks instead of touching hundreds of hashed ones. Large services are split into
# a power-of-two number of sub-blocks of about this many trips, which only changes when a service doubles or halves.
SERVICE_TRIPS_PER_BLOCK = {"trips.txt": 4000, "stop_times.txt": 400}
# Shapes are published already simplified, as the app does on import (SHAPE_TOLERANCE_METRES in TecSchedule.kt):
# the app keeps the same points, and shape blocks shrink by an order of magnitude.
SHAPE_TOLERANCE_METRES = 1.0
REQUIRED = {"routes.txt", "stops.txt", "trips.txt", "stop_times.txt"}
CALENDARS = {"calendar.txt", "calendar_dates.txt"}


write_atomic = schedule_v2.write_atomic


def store_block(rows, snapshot, directory: Path):
    """Writes one xz block and returns (sha256 of its rows, size of its rows, xz size)."""
    raw = BytesIO()
    for row in rows:
        raw.write(row)
        snapshot.write(row)
        if raw.tell() > MAX_BLOCK:
            raise ValueError("Bloc d’horaires trop volumineux")
    data = raw.getvalue()
    return hashlib.sha256(data).hexdigest(), len(data), schedule_v2.write_block(directory, data)


def iter_lines(stream):
    while True:
        line = stream.readline(MAX_LINE + 1)
        if not line:
            break
        if len(line) > MAX_LINE:
            raise ValueError("Ligne GTFS trop longue")
        if line.strip():
            yield line.rstrip(b"\r\n") + b"\n"


def parse_fields(line: bytes):
    return next(csv.reader([line.decode("utf-8")], strict=True))


def owner_hash(owner: str) -> int:
    return int.from_bytes(hashlib.sha256(owner.encode("utf-8")).digest()[:2], "big")


def hashed_buckets(buckets: int):
    @lru_cache(maxsize=8192)
    def bucket_for(owner: str):
        return owner_hash(owner) % buckets
    return bucket_for


def service_buckets(services: dict, trips_per_block: int):
    """Buckets a trip by its service, then by trip hash inside a large service."""
    counts = {}
    for service in services.values():
        counts[service] = counts.get(service, 0) + 1

    @lru_cache(maxsize=65536)
    def bucket_for(trip_id: str):
        service = services.get(trip_id, "")
        parts = 1
        while parts * trips_per_block < counts.get(service, 1):
            parts *= 2
        return f"{service}\x1f{owner_hash(trip_id) % parts:05d}"
    return bucket_for


def trip_services(archive: ZipFile) -> dict:
    with archive.open("trips.txt") as stream:
        lines = iter_lines(stream)
        header = next(lines, None)
        if header is None:
            raise ValueError("Table GTFS vide : trips.txt")
        columns = parse_fields(header.removeprefix(b"\xef\xbb\xbf"))
        if "service_id" not in columns:
            return {}
        trip_index, service_index = columns.index("trip_id"), columns.index("service_id")
        services = {}
        for line in lines:
            fields = parse_fields(line)
            services[fields[trip_index]] = fields[service_index]
        return services


def sorted_rows(lines, key_index, order_index, bucket_for):
    for line in lines:
        fields = parse_fields(line)
        owner = fields[key_index]
        if not owner:
            raise ValueError("Identifiant GTFS vide")
        order = int(fields[order_index]) if order_index is not None else 0
        yield bucket_for(owner), owner, order, line


COORDINATE = re.compile(r"([+-]?)(\d*)(?:\.(\d*))?")


def micro_degrees(text: str):
    """Same parse as GtfsCsvReader.microDegrees in the app: None when the app would skip the row."""
    match = COORDINATE.fullmatch(text)
    if not match or not (match[2] or match[3]):
        return None
    whole = int(match[2] or "0")
    if whole > 1_000_000:
        return None
    fraction = match[3] or ""
    micros = whole * 1_000_000 + int((fraction[:6]).ljust(6, "0"))
    seventh = int(fraction[6]) if len(fraction) > 6 else 0
    beyond = any(digit != "0" for digit in fraction[7:])
    negative = match[1] == "-"
    # Math.round: an exact half goes towards positive infinity.
    if (seventh > 5 or (seventh == 5 and beyond)) if negative else seventh >= 5:
        micros += 1
    return -micros if negative else micros


def simplified_shape(lines, columns):
    """The rows of one shape (ordered by sequence) the app would keep after its own simplification.

    Mirrors ShapePoints.simplified in the app: rows it would skip are dropped, the first row of a repeated sequence
    is kept, and Douglas-Peucker keeps every point further than SHAPE_TOLERANCE_METRES from the simplified line.
    """
    sequence_index = columns.index("shape_pt_sequence")
    lat_index, lon_index = columns.index("shape_pt_lat"), columns.index("shape_pt_lon")
    points = []
    last_sequence = None
    for line in lines:
        fields = parse_fields(line)
        latitude = micro_degrees(fields[lat_index]) if lat_index < len(fields) else None
        longitude = micro_degrees(fields[lon_index]) if lon_index < len(fields) else None
        if latitude is None or longitude is None:
            continue
        if not -90_000_000 <= latitude <= 90_000_000 or not -180_000_000 <= longitude <= 180_000_000:
            continue
        sequence = int(fields[sequence_index])
        if sequence == last_sequence:
            continue
        last_sequence = sequence
        points.append((latitude, longitude, line))
    count = len(points)
    if count == 0:
        return []
    keep = [False] * count
    keep[0] = keep[-1] = True
    metres_per_micro = 0.111195
    # Integer division like the app's Long arithmetic (truncated towards zero).
    total = sum(latitude for latitude, _, _ in points)
    mean = (abs(total) // count) * (1 if total >= 0 else -1) / 1e6
    x_scale = metres_per_micro * math.cos(math.radians(mean))
    xs = [longitude * x_scale for _, longitude, _ in points]
    ys = [latitude * metres_per_micro for latitude, _, _ in points]
    stack = [(0, count - 1)] if count > 2 else []
    while stack:
        first, last = stack.pop()
        ax, ay = xs[first], ys[first]
        dx, dy = xs[last] - ax, ys[last] - ay
        length = math.hypot(dx, dy)
        farthest, distance = -1, SHAPE_TOLERANCE_METRES
        for position in range(first + 1, last):
            px, py = xs[position] - ax, ys[position] - ay
            gap = math.hypot(px, py) if length == 0.0 else abs(dx * py - dy * px) / length
            if gap > distance:
                distance, farthest = gap, position
        if farthest >= 0:
            keep[farthest] = True
            stack.append((first, farthest))
            stack.append((farthest, last))
    return [line for (_, _, line), kept in zip(points, keep) if kept]


def simplified_shapes(rows, columns):
    """rows: (owner, line) of one block, ordered by shape then sequence."""
    for _, group in groupby(rows, key=lambda row: row[0]):
        yield from simplified_shape((line for _, line in group), columns)


def publish_table(archive: ZipFile, name: str, db: sqlite3.Connection, directory: Path, snapshot, services=None):
    owner, order, buckets = TABLES[name]
    if services and name in SERVICE_TRIPS_PER_BLOCK:
        bucket_for = service_buckets(services, SERVICE_TRIPS_PER_BLOCK[name])
    else:
        bucket_for = hashed_buckets(buckets)
    with archive.open(name) as stream:
        lines = iter_lines(stream)
        header = next(lines, None)
        if header is None:
            raise ValueError(f"Table GTFS vide : {name}")
        header = header.removeprefix(b"\xef\xbb\xbf")
        columns = parse_fields(header)
        key_index = columns.index(owner)
        order_index = columns.index(order) if order else None
        with db:
            db.execute("DELETE FROM rows")
            inserted = db.executemany(
                "INSERT INTO rows VALUES (?, ?, ?, ?)",
                sorted_rows(lines, key_index, order_index, bucket_for),
            )
            if inserted.rowcount == 0 and name in REQUIRED:
                raise ValueError(f"Table GTFS vide : {name}")
    blocks = [("header", *store_block((header,), snapshot, directory))]
    rows = db.execute("SELECT bucket, owner, line FROM rows ORDER BY bucket, owner, sequence, line")
    for bucket, group in groupby(rows, key=lambda row: row[0]):
        lines = ((owner, line) for _, owner, line in group)
        if name == "shapes.txt":
            kept = simplified_shapes(lines, columns)
        else:
            kept = (line for _, line in lines)
        blocks.append((str(bucket), *store_block(kept, snapshot, directory)))
    return name, blocks


def publish(archive_path: Path, output: Path, published: date, previous=None, signing_key: bytes | None = None):
    """Writes catalogue v2 (xz blocks, patches, pack and snapshot) under output/schedule/v2.

    previous loads files of the last publication (relative paths); by default it reads them from output.
    signing_key (PEM, EC P-256) signs the manifest; without it the apps that check signatures ignore the publication.
    """
    output.mkdir(parents=True, exist_ok=True)
    before = schedule_v2.PreviousPublication(previous or schedule_v2.directory_loader(output))
    with TemporaryDirectory(dir=output, prefix=".letec-schedule-") as work:
        return _publish(archive_path, output / "schedule" / "v2", published, Path(work) / "schedule.xz", before,
                        signing_key)


def _publish(archive_path: Path, root: Path, published: date, snapshot_path: Path, before, signing_key):
    with ZipFile(archive_path) as archive, TemporaryDirectory(prefix="letec-schedule-sort-") as scratch:
        names = archive.namelist()
        entries = [name for name in TABLES if name in names]
        if not REQUIRED.issubset(entries) or not CALENDARS.intersection(entries):
            raise ValueError("Archive GTFS incomplète")
        if any(names.count(name) != 1 for name in entries):
            raise ValueError("Archive GTFS avec des tables dupliquées")
        if sum(archive.getinfo(name).file_size for name in entries) > MAX_TABLES:
            raise ValueError("Les tables GTFS sont trop volumineuses")
        with closing(sqlite3.connect(Path(scratch) / "sort.db")) as db:
            db.execute("PRAGMA journal_mode=OFF")
            db.execute("PRAGMA synchronous=OFF")
            db.execute("PRAGMA temp_store=FILE")
            db.execute("CREATE TABLE rows (bucket INTEGER, owner TEXT, sequence INTEGER, line BLOB)")
            # Preset 6 keeps an 8 MiB dictionary: older apps decode with a 16 MiB memory limit.
            with BufferedWriter(lzma.open(snapshot_path, "wb", preset=6), buffer_size=1024**2) as snapshot:
                services = trip_services(archive)
                tables = [publish_table(archive, name, db, root / "blocks", snapshot, services) for name in entries]
    blocks = [block for _, table in tables for block in table]
    total = sum(xz_size for _, _, _, xz_size in blocks)
    expanded = sum(size for _, _, size, _ in blocks)
    snapshot_size = snapshot_path.stat().st_size
    if max(total, snapshot_size) > MAX_ARCHIVE or expanded > MAX_TABLES:
        raise ValueError("Publication GTFS trop volumineuse")
    with snapshot_path.open("rb") as source:
        snapshot_hash = hashlib.file_digest(source, "sha256").hexdigest()
    snapshots = root / "snapshots"
    snapshots.mkdir(parents=True, exist_ok=True)
    snapshot_path.replace(snapshots / f"{snapshot_hash}.xz")
    return schedule_v2.publish_v2(root, published, tables, {"sha256": snapshot_hash, "size": snapshot_size}, before,
                                  write_atomic, signing_key)


def download_archive(archive: Path, validators):
    headers = {"Accept": "application/zip"}
    if validators.get("etag"):
        headers["If-None-Match"] = validators["etag"]
    if validators.get("modified"):
        headers["If-Modified-Since"] = validators["modified"]
    try:
        response = urlopen(Request(STATIC_URL, headers=headers), timeout=60)
    except HTTPError as error:
        if error.code != 304:
            raise
        error.close()
        return None
    with response, archive.open("wb") as target:
        size = 0
        while chunk := response.read(1024**2):
            size += len(chunk)
            if size > MAX_ARCHIVE:
                raise ValueError("Archive GTFS trop volumineuse")
            target.write(chunk)
        modified = response.headers.get("Last-Modified")
        published = parsedate_to_datetime(modified).date() if modified else datetime.now(timezone.utc).date()
        return published, {"etag": response.headers.get("ETag"), "modified": modified}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True, help="Racine de publication statique")
    parser.add_argument("--archive", type=Path, help="Archive locale. Sans option, télécharge le GTFS officiel.")
    parser.add_argument("--published", type=date.fromisoformat, help="Date de publication YYYY-MM-DD")
    parser.add_argument("--previous", help="Adresse de la publication précédente, pour les correctifs v2")
    parser.add_argument("--state", type=Path, help="Fichier privé pour mémoriser les validateurs HTTP")
    parser.add_argument("--signing-key", type=Path,
                        help="Clé privée EC P-256 (PEM) qui signe le catalogue. Sinon : variable LETEC_SCHEDULE_SIGNING_KEY.")
    parser.add_argument("--unsigned", action="store_true", help="Publier sans signature (essais locaux uniquement)")
    args = parser.parse_args()
    if args.signing_key:
        signing_key = args.signing_key.read_bytes()
    else:
        signing_key = os.environ.get("LETEC_SCHEDULE_SIGNING_KEY", "").encode("utf-8") or None
    if signing_key is None and not args.unsigned:
        parser.error("clé de signature absente : --signing-key, LETEC_SCHEDULE_SIGNING_KEY ou --unsigned")
    previous = schedule_v2.url_loader(args.previous) if args.previous else None
    if args.archive:
        published = args.published or datetime.fromtimestamp(args.archive.stat().st_mtime, timezone.utc).date()
        manifest = publish(args.archive, args.output, published, previous, signing_key)
    else:
        validators = {}
        manifest_path = args.output / "schedule" / "v2" / "manifest.json"
        if args.state and args.state.is_file() and manifest_path.is_file():
            validators = json.loads(args.state.read_text(encoding="utf-8"))
        with TemporaryDirectory(prefix="letec-schedule-download-") as work:
            archive = Path(work) / "tec.zip"
            fetched = download_archive(archive, validators)
            if fetched is None:
                print("Archive GTFS inchangée")
                return
            published, validators = fetched
            manifest = publish(archive, args.output, args.published or published, previous, signing_key)
        if args.state:
            write_atomic(args.state, json.dumps(validators).encode("utf-8"))
    print(f"Horaires du {manifest['published']} publiés, {len(manifest['files'])} tables")


if __name__ == "__main__":
    main()
