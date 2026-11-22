from datetime import date
import gzip
import hashlib
import lzma
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from server.publish_schedule import publish


class SchedulePublisherTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.output = self.root / "schedule" / "v1"
        self.date = date(2026, 11, 14)
        self.tables = {
            "routes.txt": ["route_id,route_long_name", 'R,"Namur, gare"'],
            "stops.txt": ["stop_id,stop_name", 'A,"Rue ""Nord"""', "B,Parc"],
            "trips.txt": ["trip_id,route_id,service_id", "t1,R,S", "t2,R,S"],
            "stop_times.txt": [
                "trip_id,stop_sequence,stop_id,departure_time",
                "t1,10,B,09:15:00",
                "t1,2,A,09:00:00",
                "t2,1,A,10:00:00",
            ],
            "calendar_dates.txt": ["service_id,date,exception_type", "S,20261115,1"],
            "agency.txt": ["agency_id,agency_name", "TEC,LETEC"],
        }

    def publish(self):
        archive = self.root / "source.zip"
        with ZipFile(archive, "w") as zip_file:
            for name, rows in self.tables.items():
                zip_file.writestr(name, ("\r\n".join(rows) + "\r\n").encode("utf-8"))
        return publish(archive, self.root, self.date)

    def table(self, manifest, name):
        return next(table for table in manifest["files"] if table["name"] == name)

    def decode(self, table):
        data = []
        for block in table["blocks"]:
            payload = (self.output / "blocks" / f"{block['sha256']}.gz").read_bytes()
            self.assertEqual(len(payload), block["size"])
            self.assertEqual(hashlib.sha256(payload).hexdigest(), block["sha256"])
            data.append(gzip.decompress(payload))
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
        self.assertNotIn("t2,R,S", self.decode(self.table(updated, "trips.txt")))
        self.assertNotIn("t2,1,A,10:00:00", self.decode(self.table(updated, "stop_times.txt")))
        current = (self.output / "manifest.json").read_bytes()
        del self.tables["calendar_dates.txt"]
        with self.assertRaisesRegex(ValueError, "incomplète"):
            self.publish()
        self.assertEqual(current, (self.output / "manifest.json").read_bytes())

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
                    expanded = block["expanded"]
                    block_path = self.output / "blocks" / f"{block['sha256']}.gz"
                    raw = decoded.read(expanded["size"])
                    self.assertEqual(len(raw), expanded["size"])
                    self.assertEqual(hashlib.sha256(raw).hexdigest(), expanded["sha256"])
                    self.assertEqual(raw, gzip.decompress(block_path.read_bytes()))
            self.assertEqual(decoded.read(1), b"")
