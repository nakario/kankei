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

    def test_extension_binding_preserved(self):
        region = next(a for a in self.graph["anchors"] if a["kind"] == "region")
        region["binding"] = {
            "kind": "pdf-rect",
            "revision": region["binding"]["revision"],
            "page": 3,
            "x": 10,
            "y": 20,
            "width": 100,
            "height": 40,
        }
        load(self.db, self.graph)
        row = self.db.execute("SELECT selector FROM anchors WHERE id = ?", (region["id"],)).fetchone()
        self.assertEqual(json.loads(row[0]), region["binding"])
