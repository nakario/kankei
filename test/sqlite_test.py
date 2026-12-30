import json
from pathlib import Path
import sqlite3
import unittest
from tools.kankei_sqlite import load, query


class ProjectionTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.graph = json.loads(Path("examples/shop/shop.kankei").read_text(encoding="utf8"))

    def test_backlinks(self):
        load(self.db, self.graph)
        links = query(self.db, "pricing.py", "amount", "in")
        self.assertEqual([e["rel"] for e in links], ["explains", "verifies"])
        self.assertEqual(len(query(self.db)), 6)

    def test_dangling(self):
        self.graph["links"][0]["target"] = "not-here"
        with self.assertRaises(sqlite3.IntegrityError):
            load(self.db, self.graph)

    def test_offsets(self):
        next(a for a in self.graph["anchors"] if a["path"] == "guide.md")["binding"]["start"] += 1
        with self.assertRaises(ValueError):
            load(self.db, self.graph)
