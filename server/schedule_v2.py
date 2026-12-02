"""Catalogue v2: xz blocks keyed by their content, plus line patches between successive publications.

Apps that are several publications behind follow a chain of patches from a block they already have; apps that
need everything download the full blocks or the snapshot. Patches are kept for PATCH_DAYS days.
"""

import base64
from datetime import date, timedelta
from difflib import SequenceMatcher
import hashlib
import json
import lzma
from pathlib import Path
import subprocess
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

XZ_FILTERS = [{"id": lzma.FILTER_LZMA2, "preset": 6}]
PATCH_HEADER = b"LETEC-PATCH 1\n"
PATCH_DAYS = 30
# A patch bigger than this share of the full block is not worth publishing.
PATCH_MAX_RATIO = 0.6
MAX_MANIFEST_V2 = 2 * 1024**2
MAX_RAW_BLOCK = 32 * 1024**2
# manifest.json and its ECDSA P-256 signature in one file: the app reads both in a single response, so a CDN can
# never pair a manifest with the signature of another publication. Older apps keep reading manifest.json.
SIGNED_MANIFEST = "manifest.signed.json"


def write_atomic(path: Path, data: bytes):
    """Writes through a temporary file: an interrupted run never leaves a truncated file under the final name."""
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


def openssl(*arguments, data: bytes | None = None) -> bytes:
    result = subprocess.run(["openssl", *arguments], input=data, capture_output=True, check=False)
    if result.returncode != 0:
        raise ValueError(f"openssl {arguments[0]} : {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def sign(data: bytes, key_pem: bytes) -> bytes:
    """DER ECDSA P-256 / SHA-256 signature of data, made with openssl so the publisher needs no extra package.

    The signature is checked with the public key before it is returned: a wrong key never reaches the apps.
    """
    with TemporaryDirectory(prefix="letec-sign-") as work:
        key = Path(work) / "key.pem"
        key.write_bytes(key_pem)
        if b"NIST CURVE: P-256" not in openssl("pkey", "-in", str(key), "-noout", "-text"):
            raise ValueError("La clé de signature du catalogue doit être une clé EC P-256")
        public = Path(work) / "public.pem"
        public.write_bytes(openssl("pkey", "-in", str(key), "-pubout"))
        message = Path(work) / "manifest.json"
        message.write_bytes(data)
        signature = Path(work) / "manifest.sig"
        signature.write_bytes(openssl("dgst", "-sha256", "-sign", str(key), str(message)))
        openssl("dgst", "-sha256", "-verify", str(public), "-signature", str(signature), str(message))
        return signature.read_bytes()


def signed_manifest(encoded: bytes, key_pem: bytes) -> bytes:
    envelope = {
        "manifest": base64.b64encode(encoded).decode("ascii"),
        "signature": base64.b64encode(sign(encoded, key_pem)).decode("ascii"),
    }
    return json.dumps(envelope, separators=(",", ":")).encode("utf-8")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def xz(data: bytes) -> bytes:
    return lzma.compress(data, format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC64, filters=XZ_FILTERS)


def unxz(data: bytes) -> bytes:
    decompressor = lzma.LZMADecompressor(format=lzma.FORMAT_XZ)
    raw = decompressor.decompress(data, MAX_RAW_BLOCK + 1)
    if len(raw) > MAX_RAW_BLOCK or not decompressor.eof:
        raise ValueError("Bloc xz invalide ou trop volumineux")
    return raw


def lines(data: bytes) -> list[bytes]:
    """Splits on LF only, like the app (bytes.splitlines would also split on CR)."""
    parts = data.split(b"\n")
    out = [part + b"\n" for part in parts[:-1]]
    if parts[-1]:
        out.append(parts[-1])
    return out


def make_patch(old: bytes, new: bytes) -> bytes:
    """Line patch: "=n" copies n base lines, "-n" skips n base lines, "+n" inserts the n following lines."""
    base, target = lines(old), lines(new)
    out = [PATCH_HEADER]
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, base, target, autojunk=False).get_opcodes():
        if tag == "equal":
            out.append(b"=%d\n" % (i2 - i1))
            continue
        if i2 > i1:
            out.append(b"-%d\n" % (i2 - i1))
        if j2 > j1:
            out.append(b"+%d\n" % (j2 - j1))
            out.extend(target[j1:j2])
    return b"".join(out)


def apply_patch(old: bytes, patch: bytes) -> bytes:
    base = lines(old)
    if not patch.startswith(PATCH_HEADER):
        raise ValueError("Correctif inconnu")
    ops = lines(patch[len(PATCH_HEADER):])
    out, position, index = [], 0, 0
    while index < len(ops):
        op = ops[index]
        kind, count = op[:1], int(op[1:])
        index += 1
        if kind == b"=":
            if position + count > len(base):
                raise ValueError("Correctif hors du bloc")
            out.extend(base[position:position + count])
            position += count
        elif kind == b"-":
            position += count
        elif kind == b"+":
            if index + count > len(ops):
                raise ValueError("Correctif tronqué")
            out.extend(ops[index:index + count])
            index += count
        else:
            raise ValueError("Opération de correctif inconnue")
    if position != len(base):
        raise ValueError("Correctif incomplet")
    return b"".join(out)


def url_loader(base_url: str):
    def load(path: str):
        try:
            with urlopen(f"{base_url.rstrip('/')}/{path}", timeout=60) as response:
                return response.read()
        except (HTTPError, URLError, TimeoutError):
            return None
    return load


def directory_loader(root: Path):
    def load(path: str):
        file = root / path
        return file.read_bytes() if file.is_file() else None
    return load


class PreviousPublication:
    """What the last v2 publication offers: bucket contents and still-valid patches."""

    def __init__(self, load):
        self.load = load
        self.buckets, self.patches = {}, []
        try:
            buckets = load("schedule/v2/buckets.json")
            manifest = load("schedule/v2/manifest.json")
            if buckets and manifest:
                self.buckets = json.loads(buckets)
                self.patches = json.loads(manifest).get("patches", [])
        except ValueError:
            self.buckets, self.patches = {}, []

    def block(self, digest: str):
        data = self.load(f"schedule/v2/blocks/{digest}.xz")
        if data is None:
            return None
        try:
            raw = unxz(data)
        except (ValueError, lzma.LZMAError):
            return None
        return raw if sha256(raw) == digest else None

    def patch(self, entry):
        data = self.load(f"schedule/v2/patches/{entry['sha256']}.xz")
        return data if data is not None and sha256(data) == entry["sha256"] else None


def block_matches(path: Path, digest: str) -> bool:
    """True when the xz file at path holds exactly the rows whose SHA-256 is digest."""
    try:
        return sha256(unxz(path.read_bytes())) == digest
    except (OSError, ValueError, lzma.LZMAError):
        return False


def write_block(directory: Path, raw: bytes) -> int:
    digest = sha256(raw)
    path = directory / f"{digest}.xz"
    # A file left by an interrupted run can carry the right name with damaged content: reuse it only once checked.
    if path.is_file() and block_matches(path, digest):
        return path.stat().st_size
    data = xz(raw)
    write_atomic(path, data)
    return len(data)


def write_pack(root: Path, tables) -> dict:
    """All block files back to back (tables in order, each block once), so a full download is one request.

    The app splits it with the blocks' xz sizes and keeps each block file as is. Older packs are removed by
    publish_v2 once the new manifest is written.
    """
    packs = root / "packs"
    packs.mkdir(parents=True, exist_ok=True)
    seen = set()
    digest = hashlib.sha256()
    size = 0
    temporary = packs / ".pack.tmp"
    with temporary.open("wb") as output:
        for _, blocks in tables:
            for _, block, _, _ in blocks:
                if block in seen:
                    continue
                seen.add(block)
                data = (root / "blocks" / f"{block}.xz").read_bytes()
                output.write(data)
                digest.update(data)
                size += len(data)
    name = digest.hexdigest()
    temporary.replace(packs / f"{name}.xz")
    return {"sha256": name, "size": size}


def publish_v2(root: Path, published: date, tables, snapshot: dict, previous: PreviousPublication, write_atomic,
               signing_key: bytes | None = None):
    """tables: [(name, [(bucket_key, raw_hash, raw_size, xz_size)])]. Blocks are already in root/blocks.

    With signing_key (PEM, EC P-256), also writes SIGNED_MANIFEST, the manifest the apps trust.
    """
    patches_dir = root / "patches"
    patches_dir.mkdir(parents=True, exist_ok=True)
    patches, seen = [], set()

    def add(entry, data):
        key = (entry["from"], entry["to"])
        if key in seen or entry["from"] == entry["to"]:
            return
        seen.add(key)
        write_atomic(patches_dir / f"{entry['sha256']}.xz", data)
        patches.append(entry)

    for name, blocks in tables:
        old_buckets = previous.buckets.get(name, {})
        for key, digest, _, xz_size in blocks:
            old = old_buckets.get(key)
            if not old or old == digest:
                continue
            base = previous.block(old)
            if base is None:
                continue
            target = unxz((root / "blocks" / f"{digest}.xz").read_bytes())
            data = xz(make_patch(base, target))
            if len(data) < PATCH_MAX_RATIO * xz_size:
                add({"from": old, "to": digest, "sha256": sha256(data), "size": len(data),
                     "published": published.isoformat()}, data)

    oldest = published - timedelta(days=PATCH_DAYS)
    for entry in previous.patches:
        try:
            kept = date.fromisoformat(entry["published"]) >= oldest
        except (KeyError, TypeError, ValueError):
            kept = False
        if kept:
            data = previous.patch(entry)
            if data is not None:
                add(entry, data)

    manifest = {
        "version": 2, "published": published.isoformat(),
        "files": [{"name": name, "blocks": [{"sha256": d, "size": s, "xz": x} for _, d, s, x in blocks]}
                  for name, blocks in tables],
        "snapshot": snapshot,
        "pack": write_pack(root, tables),
        "patches": patches,
    }
    encoded = json.dumps(manifest, separators=(",", ":")).encode("utf-8")
    while len(encoded) > MAX_MANIFEST_V2 and manifest["patches"]:
        manifest["patches"].sort(key=lambda entry: entry["published"])
        del manifest["patches"][: max(1, len(manifest["patches"]) // 10)]
        encoded = json.dumps(manifest, separators=(",", ":")).encode("utf-8")
    # Signed before anything is written: a signing failure leaves the previous publication untouched.
    signed = signed_manifest(encoded, signing_key) if signing_key else None
    buckets = {name: {key: d for key, d, _, _ in blocks} for name, blocks in tables}
    write_atomic(root / "buckets.json", json.dumps(buckets, separators=(",", ":")).encode("utf-8"))
    write_atomic(root / "manifest.json", encoded)
    if signed:
        write_atomic(root / SIGNED_MANIFEST, signed)
    else:
        (root / SIGNED_MANIFEST).unlink(missing_ok=True)
    # Files only the previous manifest named go once the new one is in place.
    kept = {entry["sha256"] for entry in manifest["patches"]}
    for file in patches_dir.iterdir():
        if file.name.removesuffix(".xz") not in kept:
            file.unlink()
    for old in (root / "packs").glob("*.xz"):
        if old.stem != manifest["pack"]["sha256"]:
            old.unlink()
    return manifest
