import base64
from datetime import date
import hashlib
import lzma
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from server.publish_schedule import publish
from server import schedule_v2
import json
from datetime import timedelta


class SchedulePublisherTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.output = self.root / "schedule" / "v2"
        self.date = date(2026, 11, 14)
        self.tables = {
            "routes.txt": ["route_id,route_long_name", 'R,"Namur, gare"'],
            "stops.txt": ["stop_id,stop_name", 'A,"Rue ""Nord"""', "B,Parc"],
            "trips.txt": ["trip_id,route_id,service_id", "t1,R,S", "t2,R,W"],
            "stop_times.txt": [
                "trip_id,stop_sequence,stop_id,departure_time",
                "t1,10,B,09:15:00",
                "t1,2,A,09:00:00",
                "t2,1,A,10:00:00",
            ],
            "calendar_dates.txt": ["service_id,date,exception_type", "S,20261115,1", "W,20261116,1"],
            "agency.txt": ["agency_id,agency_name", "TEC,LETEC"],
        }

    def publish(self, signing_key=None):
        archive = self.root / "source.zip"
        with ZipFile(archive, "w") as zip_file:
            for name, rows in self.tables.items():
                zip_file.writestr(name, ("\r\n".join(rows) + "\r\n").encode("utf-8"))
        return publish(archive, self.root, self.date, signing_key=signing_key)

    def verifies(self, key_pem, data, signature):
        """True when openssl accepts signature over data with the public half of key_pem."""
        work = Path(self.enterContext(TemporaryDirectory()))
        (work / "key.pem").write_bytes(key_pem)
        (work / "public.pem").write_bytes(schedule_v2.openssl("pkey", "-in", str(work / "key.pem"), "-pubout"))
        (work / "data").write_bytes(data)
        (work / "sig").write_bytes(signature)
        try:
            schedule_v2.openssl("dgst", "-sha256", "-verify", str(work / "public.pem"), "-signature", str(work / "sig"),
                                str(work / "data"))
            return True
        except ValueError:
            return False

    @staticmethod
    def new_key(curve="P-256"):
        return schedule_v2.openssl("genpkey", "-algorithm", "EC", "-pkeyopt", f"ec_paramgen_curve:{curve}")

    def v2(self):
        return json.loads((self.root / "schedule" / "v2" / "manifest.json").read_bytes())

    def v2_raw(self, digest):
        return schedule_v2.unxz((self.root / "schedule" / "v2" / "blocks" / f"{digest}.xz").read_bytes())

    def v2_patch(self, entry):
        data = (self.root / "schedule" / "v2" / "patches" / f"{entry['sha256']}.xz").read_bytes()
        self.assertEqual(entry["sha256"], hashlib.sha256(data).hexdigest())
        return schedule_v2.unxz(data)

    def table(self, manifest, name):
        return next(table for table in manifest["files"] if table["name"] == name)

    def decode(self, table):
        data = []
        for block in table["blocks"]:
            payload = (self.output / "blocks" / f"{block['sha256']}.xz").read_bytes()
            self.assertEqual(len(payload), block["xz"])
            raw = schedule_v2.unxz(payload)
            self.assertEqual(len(raw), block["size"])
            self.assertEqual(hashlib.sha256(raw).hexdigest(), block["sha256"])
            data.append(raw)
        return b"".join(data).decode("utf-8").splitlines()

    def test_same_blocks_after_reordering_and_only_changed_bucket_after_edit(self):
        before = self.publish()
        for rows in self.tables.values():
            rows[1:] = reversed(rows[1:])
        self.assertEqual(before, self.publish())
        original = self.table(before, "stop_times.txt")
        self.assertEqual(len(original["blocks"]), 3)
        self.tables["stop_times.txt"][1] = "t2,1,A,10:10:00"
        after = self.publish()
        edited = self.table(after, "stop_times.txt")
        self.assertEqual(1, sum(left != right for left, right in zip(original["blocks"], edited["blocks"])))
        for table in before["files"]:
            if table["name"] != original["name"]:
                self.assertEqual(table, self.table(after, table["name"]))
        data = self.decode(edited)
        self.assertEqual(data[0], self.tables["stop_times.txt"][0])
        self.assertLess(data.index("t1,2,A,09:00:00"), data.index("t1,10,B,09:15:00"))
        self.assertIn("t2,1,A,10:10:00", data)
        self.assertNotIn("t2,1,A,10:00:00", data)
        self.assertIn('A,"Rue ""Nord"""', self.decode(self.table(after, "stops.txt")))

    def test_removed_course_and_failed_publication(self):
        self.publish()
        self.tables["trips.txt"].pop()
        self.tables["stop_times.txt"].pop()
        updated = self.publish()
        self.assertNotIn("t2,R,W", self.decode(self.table(updated, "trips.txt")))
        self.assertNotIn("t2,1,A,10:00:00", self.decode(self.table(updated, "stop_times.txt")))
        current = (self.output / "manifest.json").read_bytes()
        del self.tables["calendar_dates.txt"]
        with self.assertRaisesRegex(ValueError, "incomplète"):
            self.publish()
        self.assertEqual(current, (self.output / "manifest.json").read_bytes())

    def test_expired_service_removes_whole_blocks(self):
        trips = self.tables["trips.txt"]
        stop_times = self.tables["stop_times.txt"]
        for index in range(3, 40):
            trips.append(f"x{index},R,{'S' if index % 2 else 'W'}")
            stop_times.append(f"x{index},1,A,11:00:00")
        trips.extend(f"e{index},R,E" for index in range(30))
        stop_times.extend(f"e{index},1,B,12:00:00" for index in range(30))
        before = self.publish()
        trips[:] = [row for row in trips if not row.endswith(",E")]
        stop_times[:] = [row for row in stop_times if not row.startswith("e")]
        after = self.publish()
        for name in ("trips.txt", "stop_times.txt"):
            old = {block["sha256"] for block in self.table(before, name)["blocks"]}
            new = [block["sha256"] for block in self.table(after, name)["blocks"]]
            self.assertTrue(set(new) < old, name)
            self.assertEqual(len(old) - 1, len(new), name)

    def test_large_service_is_split_in_power_of_two_blocks(self):
        from server.publish_schedule import service_buckets
        services = {f"t{index}": "BIG" for index in range(1000)}
        bucket_for = service_buckets(services, 400)
        self.assertEqual(4, len({bucket_for(trip) for trip in services}))

    def test_patch_round_trip(self):
        nl = b"\n"
        numbers = lambda values: b"".join(b"%d" % i + nl for i in values)
        cases = [
            (b"", b"a" + nl), (b"a" + nl, b""),
            (b"a\nb\nc\n", b"a\nc\nd\n"),
            (b"h\n" + numbers(range(500)), b"h\n" + numbers(range(3, 520, 2))),
        ]
        for old, new in cases:
            self.assertEqual(new, schedule_v2.apply_patch(old, schedule_v2.make_patch(old, new)))
        with self.assertRaises(ValueError):
            schedule_v2.apply_patch(b"x\n", schedule_v2.make_patch(b"a\nb\n", b"a\n"))

    def test_publish_returns_the_written_manifest_and_no_v1_catalogue(self):
        manifest = self.publish()
        self.assertEqual(2, manifest["version"])
        self.assertEqual(manifest, self.v2())
        self.assertFalse((self.root / "schedule" / "v1").exists())

    def test_pack_is_every_block_back_to_back(self):
        self.publish()
        manifest = self.v2()
        pack = manifest["pack"]
        data = (self.root / "schedule" / "v2" / "packs" / f"{pack['sha256']}.xz").read_bytes()
        self.assertEqual(pack["size"], len(data))
        self.assertEqual(pack["sha256"], hashlib.sha256(data).hexdigest())
        offset, seen = 0, set()
        for table in manifest["files"]:
            for block in table["blocks"]:
                if block["sha256"] in seen:
                    continue
                seen.add(block["sha256"])
                piece = data[offset:offset + block["xz"]]
                offset += block["xz"]
                self.assertEqual(block["sha256"], hashlib.sha256(schedule_v2.unxz(piece)).hexdigest())
        self.assertEqual(len(data), offset)

    def test_truncated_block_left_by_an_interrupted_run_is_written_again(self):
        self.publish()
        blocks = self.root / "schedule" / "v2" / "blocks"
        entry = self.table(self.v2(), "stop_times.txt")["blocks"][-1]
        damaged = blocks / f"{entry['sha256']}.xz"
        damaged.write_bytes(damaged.read_bytes()[:-8])
        self.publish()
        self.assertEqual(entry["sha256"], hashlib.sha256(self.v2_raw(entry["sha256"])).hexdigest())
        self.assertEqual(entry["xz"], damaged.stat().st_size)
        self.assertEqual([], [path.name for path in blocks.iterdir() if not path.name.endswith(".xz")])

    def test_previous_pack_is_removed_once_the_new_manifest_is_written(self):
        self.publish()
        packs = self.root / "schedule" / "v2" / "packs"
        first = self.v2()["pack"]["sha256"]
        self.tables["stops.txt"].append("C,Gare")
        self.publish()
        second = self.v2()["pack"]["sha256"]
        self.assertNotEqual(first, second)
        self.assertEqual([f"{second}.xz"], sorted(path.name for path in packs.glob("*.xz")))

    def test_signed_manifest_holds_the_manifest_and_its_signature(self):
        key = self.new_key()
        self.publish(key)
        envelope = json.loads((self.output / schedule_v2.SIGNED_MANIFEST).read_bytes())
        manifest = base64.b64decode(envelope["manifest"])
        signature = base64.b64decode(envelope["signature"])
        self.assertEqual((self.output / "manifest.json").read_bytes(), manifest)
        self.assertTrue(self.verifies(key, manifest, signature))
        self.assertFalse(self.verifies(key, manifest.replace(b'"version":2', b'"version":3'), signature))
        self.assertFalse(self.verifies(self.new_key(), manifest, signature))

    def test_unsigned_publication_removes_the_previous_signed_manifest(self):
        self.publish(self.new_key())
        self.publish()
        self.assertFalse((self.output / schedule_v2.SIGNED_MANIFEST).exists())

    def test_key_that_is_not_p256_is_refused_before_anything_is_written(self):
        self.publish(self.new_key())
        names = ("manifest.json", schedule_v2.SIGNED_MANIFEST)
        before = [(self.output / name).read_bytes() for name in names]
        self.tables["stops.txt"].append("C,Gare")
        with self.assertRaisesRegex(ValueError, "P-256"):
            self.publish(self.new_key("P-384"))
        self.assertEqual(before, [(self.output / name).read_bytes() for name in names])

    def test_patches_chain_across_publications_and_expire(self):
        stops = self.tables["stops.txt"]
        stops.extend(f"S{index},Arrêt {index}" for index in range(400))
        self.publish()
        first = {block["sha256"] for table in self.v2()["files"] for block in table["blocks"]}
        versions = []
        for day in range(1, 4):
            self.date += timedelta(days=1)
            stops[5 + day] = f"S{day},Arrêt modifié {day}"
            self.publish()
            versions.append(self.v2())
        patches = versions[-1]["patches"]
        self.assertEqual(3, len({entry["published"] for entry in patches}))
        # An app still on the first publication rebuilds every changed block by following the chain.
        by_target = {entry["to"]: entry for entry in patches}
        for table in versions[-1]["files"]:
            for block in table["blocks"]:
                if block["sha256"] in first:
                    continue
                chain, target = [], block["sha256"]
                while target not in first:
                    chain.append(by_target[target])
                    target = chain[-1]["from"]
                raw = self.v2_raw(target)
                for entry in reversed(chain):
                    raw = schedule_v2.apply_patch(raw, self.v2_patch(entry))
                    self.assertEqual(entry["to"], hashlib.sha256(raw).hexdigest())
                self.assertEqual(block["sha256"], hashlib.sha256(raw).hexdigest())
        self.date += timedelta(days=schedule_v2.PATCH_DAYS + 2)
        self.publish()
        self.assertEqual([], self.v2()["patches"])

    def test_snapshot_matches_every_individual_block(self):
        manifest = self.publish()
        snapshot = manifest["snapshot"]
        path = self.output / "snapshots" / f"{snapshot['sha256']}.xz"
        payload = path.read_bytes()
        self.assertEqual(snapshot["size"], len(payload))
        self.assertEqual(snapshot["sha256"], hashlib.sha256(payload).hexdigest())
        with lzma.open(path, "rb") as decoded:
            for table in manifest["files"]:
                for block in table["blocks"]:
                    raw = decoded.read(block["size"])
                    self.assertEqual(len(raw), block["size"])
                    self.assertEqual(hashlib.sha256(raw).hexdigest(), block["sha256"])
                    self.assertEqual(raw, self.v2_raw(block["sha256"]))
            self.assertEqual(decoded.read(1), b"")

    def test_shapes_are_published_simplified_like_the_app_does(self):
        # Along a parallel at 50.4°: 0.0001° of longitude is about 7 m, 0.00003° of latitude about 3.3 m.
        self.tables["shapes.txt"] = [
            "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence",
            "s1,50.400000,4.400000,1",
            "s1,50.400016,4.400100,2",  # 0.1 m off the line from 1 to 3: dropped
            "s1,50.400030,4.400200,3",  # 3.3 m off the line from 1 to 5: kept
            "s1,50.400031,4.400250,3",  # repeated sequence: the app keeps the first one
            "s1,north,4.400250,4",  # unreadable: the app skips it
            "s1,50.400015,4.400300,5",  # on the line from 3 to 6: dropped
            "s1,50.400000,4.400400,6",
            "s2,50.500000,4.500000,1",
            "s2,50.500000,4.500100,2",
        ]
        manifest = self.publish()
        rows = self.decode(self.table(manifest, "shapes.txt"))
        self.assertEqual(rows[0], "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence")
        self.assertEqual(sorted(rows[1:]), [
            "s1,50.400000,4.400000,1",
            "s1,50.400000,4.400400,6",
            "s1,50.400030,4.400200,3",
            "s2,50.500000,4.500000,1",
            "s2,50.500000,4.500100,2",
        ])
        rows = self.tables["shapes.txt"]
        rows[1:] = reversed(rows[1:])
        # Same blocks whatever the order of the archive, so an unchanged shape keeps its block and patches still apply.
        self.assertEqual(manifest, self.publish())

    def test_coordinates_are_read_like_the_app(self):
        from server.publish_schedule import micro_degrees
        self.assertEqual(micro_degrees("50.4"), 50_400_000)
        self.assertEqual(micro_degrees("+4.1234565"), 4_123_457)
        self.assertEqual(micro_degrees("-4.1234565"), -4_123_456)
        self.assertEqual(micro_degrees("-4.12345651"), -4_123_457)
        self.assertEqual(micro_degrees("-4.1234566"), -4_123_457)
        self.assertEqual(micro_degrees(".5"), 500_000)
        self.assertIsNone(micro_degrees(""))
        self.assertIsNone(micro_degrees("."))
        self.assertIsNone(micro_degrees("1e5"))
        self.assertIsNone(micro_degrees(" 50.4"))
