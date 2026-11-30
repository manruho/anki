"""Emit an Anki package with review history relative to the test run."""

import json
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


def main() -> None:
    now = datetime.now(timezone.utc)
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    collection_age = 1000
    creation = midnight - timedelta(days=collection_age)
    historic = datetime(now.year - 2, 7, 1, 12, tzinfo=timezone.utc)
    mod = int(now.timestamp())
    first_deck, second_deck = 1702376674, 1702376675
    sample = Path(__file__).with_name("sample.apkg")

    with TemporaryDirectory() as directory, ZipFile(sample) as seed:
        database = seed.extract("collection.anki2", directory)
        with closing(sqlite3.connect(database)) as conn, conn:
            config, decks = map(json.loads, conn.execute("SELECT conf, decks FROM col").fetchone())
            config["schedVer"] = 2
            decks[str(first_deck)]["name"] = "Statistics Alpha"
            decks[str(second_deck)] = dict(decks[str(first_deck)], id=second_deck, name="Statistics Beta")
            conn.execute(
                "UPDATE col SET crt = ?, conf = ?, decks = ?",
                (int(creation.timestamp()), json.dumps(config), json.dumps(decks)),
            )
            notetype = conn.execute("SELECT mid FROM notes").fetchone()[0]
            conn.execute("DELETE FROM notes")
            conn.execute("DELETE FROM cards")

            for index, (deck, front, interval, days_until_due) in enumerate([
                (first_deck, "Alpha review one", 12, 2),
                (first_deck, "Alpha review two", 28, 6),
                (first_deck, "Alpha new card", 0, 0),
                (second_deck, "Beta review one", 45, 4),
                (second_deck, "Beta review two", 68, 9),
                (second_deck, "Beta review three", 85, 13),
            ]):
                added = historic - timedelta(days=7) if interval else now
                nid = int(added.timestamp() * 1000) + index * 10
                cid = nid + 1
                tag = " alpha " if deck == first_deck else " beta "
                conn.execute(
                    "INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, 0, 0, '')",
                    (nid, f"webStats{index}", notetype, mod, tag, f"{front}\x1fAnswer", front),
                )
                data = json.dumps({"s": interval * 1.2, "d": 3.0 + index, "dr": 0.9})
                conn.execute(
                    "INSERT INTO cards VALUES (?, ?, ?, 0, ?, -1, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, ?)",
                    (cid, nid, deck, mod, 2 if interval else 0, 2 if interval else 0,
                     collection_age + days_until_due if interval else 1, interval, 2500 if interval else 0,
                     4 if interval else 0, data if interval else ""),
                )
                if interval:
                    for review, (when, button, ivl, previous) in enumerate([
                        (historic + timedelta(days=index), 3, 1, 0),
                        (midnight - timedelta(days=22 + index, hours=8), 3, 12, 1),
                        (midnight - timedelta(days=10 + index, hours=10), 1, 1, 12),
                        (midnight - timedelta(days=2 + index, hours=7), 4, interval, 1),
                    ]):
                        conn.execute(
                            "INSERT INTO revlog VALUES (?, ?, -1, ?, ?, ?, 2500, ?, ?)",
                            (int(when.timestamp() * 1000), cid, button, ivl, previous, 1800 + index * 450,
                             0 if review == 0 else 2 if button == 1 else 1),
                        )

        with ZipFile(sys.stdout.buffer, "w", ZIP_DEFLATED) as archive:
            archive.write(database, "collection.anki2")
            archive.writestr("media", seed.read("media"))


if __name__ == "__main__":
    main()
