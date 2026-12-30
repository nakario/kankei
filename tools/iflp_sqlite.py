"""Read an IFLP 0.2 snapshot with standard Python and query a SQLite projection.

This reader never opens paths stored in the graph. The result is a snapshot,
not a live navigation target. Run "iflp check" before exporting current data.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sqlite3
import sys


SCHEMA = """
PRAGMA foreign_keys = ON;
CREATE TABLE anchors(
    id TEXT PRIMARY KEY, path TEXT NOT NULL, kind TEXT NOT NULL,
    label TEXT NOT NULL, status TEXT NOT NULL,
    revision TEXT NOT NULL, selector TEXT NOT NULL
);
CREATE TABLE links(
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL REFERENCES anchors(id),
    target TEXT NOT NULL REFERENCES anchors(id),
    rel TEXT NOT NULL, owner TEXT NOT NULL, status TEXT NOT NULL,
    CHECK (source <> target), UNIQUE (source, target, rel, owner)
);
CREATE INDEX by_source ON links(source, rel);
CREATE INDEX by_target ON links(target, rel);
CREATE INDEX by_location ON anchors(path, label);
CREATE VIEW neighbors AS
  SELECT id, source AS origin, target AS other, rel, owner, 'out' AS direction
    FROM links WHERE status = 'active'
  UNION ALL
  SELECT id, target, source, rel, owner, 'in'
    FROM links WHERE status = 'active';
"""


def load(conn: sqlite3.Connection, graph: dict) -> None:
    if graph["iflp"] not in ("0.2", "0.3"):
        raise ValueError("Expected IFLP 0.2 or 0.3")
    conn.executescript(SCHEMA)
    with conn:
        for a in graph["anchors"]:
            b = a["binding"]
            if b["kind"] == "text" and (
                b["start"] < 0 or len(b["exact"].encode("utf8")) != b["end"] - b["start"]
            ):
                raise ValueError("Bad byte range for " + a["id"])
            conn.execute(
                "INSERT INTO anchors VALUES (?, ?, ?, ?, ?, ?, ?)",
                (a["id"], a["path"], a["kind"], a["label"], a["status"],
                 b["revision"], json.dumps(b, ensure_ascii=False)),
            )
        conn.executemany(
            "INSERT INTO links VALUES (:id,:source,:target,:rel,:owner,:status)",
            graph["links"],
        )
        if conn.execute(
            """SELECT 1 FROM neighbors n JOIN anchors a ON a.id=n.origin
               WHERE a.status <> 'resolved' LIMIT 1"""
        ).fetchone():
            raise ValueError("Active edge has unresolved endpoint")


def query(conn: sqlite3.Connection, file=None, label=None, direction=None):
    conn.row_factory = sqlite3.Row
    return [dict(row) for row in conn.execute(
        """SELECT a.path, a.label, n.direction, n.rel,
                  b.path AS other_path, b.label AS other_label, n.owner, n.id
           FROM neighbors n
           JOIN anchors a ON a.id=n.origin
           JOIN anchors b ON b.id=n.other
           WHERE (:file IS NULL OR a.path=:file)
             AND (:label IS NULL OR a.label=:label)
             AND (:direction IS NULL OR n.direction=:direction)
           ORDER BY a.path,a.label,n.rel,b.path,b.label""",
        {"file": file, "label": label, "direction": direction},
    )]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("snapshot", type=Path)
    p.add_argument("--at", help="exact workspace-relative path")
    p.add_argument("--label", help="exact anchor label")
    p.add_argument("--direction", choices=["in", "out"])
    p.add_argument("--db", type=Path, help="write a new SQLite file; never overwrite")
    args = p.parse_args()
    conn = sqlite3.connect(":memory:")
    try:
        load(conn, json.loads(args.snapshot.read_text(encoding="utf-8")))
        result = query(conn, args.at, args.label, args.direction)
        if args.db:
            with args.db.open("xb") as f:
                pass
            args.db.chmod(0o600)
            dest = sqlite3.connect(args.db)
            try:
                conn.backup(dest)
            finally:
                dest.close()
        print(json.dumps(result, indent=2, ensure_ascii=False))
    except (ValueError, KeyError, TypeError, sqlite3.Error, OSError) as exc:
        print("IFLP:", exc, file=sys.stderr)
        return 1
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
