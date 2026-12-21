import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from build_data import build
import fixture_gtfs


class FixtureTest(unittest.TestCase):
    """The browser tests (e2e/) count on this network: three lines, weekday and weekend timetables."""

    def test_fixture_network(self):
        with TemporaryDirectory() as work:
            archive = Path(work) / "f.zip"
            with ZipFile(archive, "w") as z:
                for name, text in fixture_gtfs.tables().items():
                    z.writestr(name, text)
            version = build(archive, Path(work) / "data", fixture_gtfs.FIRST)
            meta = json.loads((Path(work) / "data" / version / "meta.json").read_text())
            stops = json.loads((Path(work) / "data" / version / "stops.json").read_text())
        self.assertEqual(sorted(r[0] for r in meta["routes"]), ["1", "52", "M1"])
        self.assertIn("CHARLEROI Gare du Sud", stops["names"])
        # Monday 14 December 2026 is a weekday, Christmas runs the weekend timetable.
        week = next(m for m in meta["services"] if m[13] == "1")
        self.assertEqual(week[24], "0")


if __name__ == "__main__":
    unittest.main()
