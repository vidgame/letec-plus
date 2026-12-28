import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from build_data import TEC, Previous, build, decode_stops
import fixture_gtfs


class FixtureTest(unittest.TestCase):
    """The browser tests (e2e/) count on this network: three lines, weekday and weekend timetables."""

    def test_fixture_network(self):
        with TemporaryDirectory() as work:
            archive = Path(work) / "f.zip"
            with ZipFile(archive, "w") as z:
                for name, text in fixture_gtfs.tables().items():
                    z.writestr(name, text)
            build({TEC: (archive, fixture_gtfs.FIRST)}, Path(work) / "data")
            text, parts = Previous(str(Path(work) / "data")).network("tec")
        index = json.loads(text)
        self.assertEqual([r[0] for r in index["routes"]], ["1", "M1", "52"])  # "#t/2/…" in the browser tests
        stops = decode_stops([parts[key] for key in index["stops"]])
        self.assertEqual(stops[0].place_name, "CHARLEROI Gare du Sud")  # "#p/0" in the browser tests
        # Monday 14 December 2026 is a weekday, Christmas runs the weekend timetable.
        self.assertEqual((index["services"]["W"][13], index["services"]["W"][24]), ("1", "0"))


if __name__ == "__main__":
    unittest.main()
