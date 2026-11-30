"""Regenerate the synthetic review history used by the FSRS browser test."""

import sqlite3
from contextlib import closing
from hashlib import sha1
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def main() -> None:
    fixtures = Path(__file__).parent
    output = fixtures.parent / "tests" / "fsrs-history.apkg"
    with TemporaryDirectory() as temp, ZipFile(fixtures / "sample.apkg") as sample:
        collection = Path(temp) / "collection.anki2"
        collection.write_bytes(sample.read(collection.name))
        with closing(sqlite3.connect(collection)) as db, db:
            model_id = db.execute("SELECT mid FROM notes").fetchone()[0]
            deck_id = db.execute("SELECT did FROM cards").fetchone()[0]
            db.execute("DELETE FROM cards")
            db.execute("DELETE FROM notes")
            # Keep each initial rating/interval group above FSRS's 20-item outlier cutoff.
            for index in range(96):
                stamp = 1764331200 + index
                card_id = stamp * 1000
                front = f"Training card {index + 1}"
                checksum = int(sha1(front.encode()).hexdigest()[:8], 16)
                db.execute(
                    "INSERT INTO notes VALUES (?, ?, ?, ?, -1, ' ', ?, ?, ?, 0, '')",
                    (card_id, f"fsrs{index}", model_id, stamp, f"{front}\x1fAnswer", front, checksum),
                )
                db.execute(
                    """INSERT INTO cards VALUES
                       (?, ?, ?, 0, ?, -1, 2, 2, 1, 12, 2500, 10, 0, 0, 0, 0, 0, '')""",
                    (card_id, card_id, deck_id, stamp),
                )
                interval = 0
                for step in range(10):
                    review_id = stamp * 1000
                    rating = 3
                    if step == 0:
                        rating = 1 + index % 4
                    elif step == 1 and index % 13 == 0:
                        rating = 1
                    next_interval = 2 + 2 * (index % 4) if step == 0 else 1 + (index + step * 2) % 12
                    db.execute(
                        "INSERT INTO revlog VALUES (?, ?, -1, ?, ?, ?, 2500, 7000, ?)",
                        (review_id, card_id, rating, next_interval, interval, int(step > 0)),
                    )
                    stamp += next_interval * 86400
                    interval = next_interval
        with ZipFile(output, "w") as package:
            package.writestr(ZipInfo(collection.name), collection.read_bytes(), ZIP_DEFLATED)
            package.writestr(ZipInfo("media"), sample.read("media"), ZIP_DEFLATED)


if __name__ == "__main__":
    main()
