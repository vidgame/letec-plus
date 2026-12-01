"""Publish compressible, reusable GTFS blocks from the official TEC archive."""

import argparse
from contextlib import closing
import csv
from datetime import date, datetime, timezone
from email.utils import parsedate_to_datetime
from functools import lru_cache
import gzip
import hashlib
from io import BufferedWriter, BytesIO
from itertools import groupby
import json
import lzma
from pathlib import Path
import shutil
import sqlite3
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from server import schedule_v2


STATIC_URL = "https://opendata-discovery-gtfs-static.api.production.belgianmobility.io/api/gtfs/feed/tec/static"
MAX_ARCHIVE = 256 * 1024**2
MAX_BLOCK = 32 * 1024**2
MAX_TABLES = 2 * 1024**3
MAX_LINE = 1024**2
MAX_MANIFEST = 512 * 1024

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
REQUIRED = {"routes.txt", "stops.txt", "trips.txt", "stop_times.txt"}
CALENDARS = {"calendar.txt", "calendar_dates.txt"}


def write_atomic(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
            temporary_path = Path(temporary.name)
            temporary.write(data)
        temporary_path.replace(path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def store_block(directory: Path, rows, snapshot, v2_directory: Path):
    buffer = BytesIO()
    raw = BytesIO()
    expanded = hashlib.sha256()
    expanded_size = 0
    with gzip.GzipFile(fileobj=buffer, mode="wb", compresslevel=6, mtime=0) as compressed:
        for row in rows:
            compressed.write(row)
            raw.write(row)
            snapshot.write(row)
            expanded.update(row)
            expanded_size += len(row)
            if buffer.tell() > MAX_BLOCK:
                raise ValueError("Bloc d’horaires trop volumineux")
    data = buffer.getvalue()
    if len(data) > MAX_BLOCK:
        raise ValueError("Bloc d’horaires trop volumineux")
    digest = hashlib.sha256(data).hexdigest()
    path = directory / f"{digest}.gz"
    if not path.is_file() or path.read_bytes() != data:
        write_atomic(path, data)
    xz_size = schedule_v2.write_block(v2_directory, raw.getvalue())
    return {
        "sha256": digest, "size": len(data),
        "expanded": {"sha256": expanded.hexdigest(), "size": expanded_size},
    }, xz_size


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


def publish_table(archive: ZipFile, name: str, db: sqlite3.Connection, directory: Path, snapshot, v2_directory: Path,
                  services=None):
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
    stored = [("header", store_block(directory, (header,), snapshot, v2_directory))]
    rows = db.execute("SELECT bucket, line FROM rows ORDER BY bucket, owner, sequence, line")
    for bucket, group in groupby(rows, key=lambda row: row[0]):
        stored.append((str(bucket), store_block(directory, (line for _, line in group), snapshot, v2_directory)))
    v2_blocks = [(key, entry["expanded"]["sha256"], entry["expanded"]["size"], xz_size)
                 for key, (entry, xz_size) in stored]
    return {"name": name, "blocks": [entry for _, (entry, _) in stored]}, v2_blocks


def publish(archive_path: Path, output: Path, published: date, previous=None):
    """Writes catalogue v1 (gzip blocks, for older apps) and v2 (xz blocks and patches).

    previous loads files of the last publication (relative paths); by default it reads them from output.
    """
    output.mkdir(parents=True, exist_ok=True)
    before = schedule_v2.PreviousPublication(previous or schedule_v2.directory_loader(output))
    with TemporaryDirectory(dir=output, prefix=".letec-schedule-") as work:
        return _publish(archive_path, output / "schedule", published, Path(work) / "schedule.xz", before)


def _publish(archive_path: Path, schedule: Path, published: date, snapshot_path: Path, before):
    root = schedule / "v1"
    v2_root = schedule / "v2"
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
                published_tables = [
                    publish_table(archive, name, db, root / "blocks", snapshot, v2_root / "blocks", services)
                    for name in entries
                ]
    files = [table for table, _ in published_tables]
    v2_tables = [(table["name"], v2_blocks) for table, v2_blocks in published_tables]
    blocks = [block for table in files for block in table["blocks"]]
    total = sum(block["size"] for block in blocks)
    expanded = sum(block["expanded"]["size"] for block in blocks)
    snapshot_size = snapshot_path.stat().st_size
    with snapshot_path.open("rb") as source:
        snapshot_hash = hashlib.file_digest(source, "sha256").hexdigest()
    manifest = {
        "version": 1, "published": published.isoformat(), "files": files,
        "snapshot": {"sha256": snapshot_hash, "size": snapshot_size},
    }
    encoded = json.dumps(manifest, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_MANIFEST or max(total, snapshot_size) > MAX_ARCHIVE or expanded > MAX_TABLES:
        raise ValueError("Publication GTFS trop volumineuse")
    snapshots = root / "snapshots"
    snapshots.mkdir(parents=True, exist_ok=True)
    v2_snapshots = v2_root / "snapshots"
    v2_snapshots.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(snapshot_path, v2_snapshots / f"{snapshot_hash}.xz")
    snapshot_path.replace(snapshots / f"{snapshot_hash}.xz")
    schedule_v2.publish_v2(v2_root, published, v2_tables, {"sha256": snapshot_hash, "size": snapshot_size}, before,
                           write_atomic)
    write_atomic(root / "manifest.json", encoded)
    return manifest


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
    args = parser.parse_args()
    previous = schedule_v2.url_loader(args.previous) if args.previous else None
    if args.archive:
        published = args.published or datetime.fromtimestamp(args.archive.stat().st_mtime, timezone.utc).date()
        manifest = publish(args.archive, args.output, published, previous)
    else:
        validators = {}
        manifest_path = args.output / "schedule" / "v1" / "manifest.json"
        if args.state and args.state.is_file() and manifest_path.is_file():
            validators = json.loads(args.state.read_text(encoding="utf-8"))
        with TemporaryDirectory(prefix="letec-schedule-download-") as work:
            archive = Path(work) / "tec.zip"
            fetched = download_archive(archive, validators)
            if fetched is None:
                print("Archive GTFS inchangée")
                return
            published, validators = fetched
            manifest = publish(archive, args.output, args.published or published, previous)
        if args.state:
            write_atomic(args.state, json.dumps(validators).encode("utf-8"))
    print(f"Horaires du {manifest['published']} publiés, {len(manifest['files'])} tables")


if __name__ == "__main__":
    main()
