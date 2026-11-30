"""Regenerate sample.apkg with genanki==0.13.1."""

from pathlib import Path

import genanki


def main() -> None:
    model = genanki.Model(
        1987290081,
        "Web Anki sample basic",
        fields=[{"name": "Front"}, {"name": "Back"}],
        templates=[
            {"name": "Card 1", "qfmt": "{{Front}}", "afmt": "{{FrontSide}}<hr id=answer>{{Back}}"}
        ],
        css=".card { font: 24px system-ui; color: #263353; text-align: center; padding: 50px 20px; } "
        "hr { border: 0; border-top: 1px solid #dfe6f1; margin: 20px auto; max-width: 340px; }",
    )
    deck = genanki.Deck(1702376674, "Sample · Geography")
    deck.add_note(genanki.Note(model=model, fields=["What is the capital of Japan?", "Tokyo"]))
    genanki.Package(deck).write_to_file(str(Path(__file__).with_name("sample.apkg")), timestamp=1764288000)


if __name__ == "__main__":
    main()
