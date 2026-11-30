"""Regenerate the sample and test packages with genanki==0.13.1."""

from base64 import b64decode
from pathlib import Path
from tempfile import TemporaryDirectory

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

    test_deck = genanki.Deck(1702376675, "Card content test")
    test_deck.add_note(genanki.Note(model=model, fields=[
        '<img src="50%25.png" usemap="#map" alt="Test image">'
        '<img src="50%.png" alt="Literal percent image">'
        '<map name="map"><area alt="Map link" shape="default" href="https://example.com/"></map>'
        '<a href="https://example.com/">Link</a>'
        '<svg><a xlink:href="https://example.com/"><text x="0" y="20">SVG link</text></a></svg>'
        '<svg width="30" height="30"><defs>'
        '<linearGradient id="colors"><stop stop-color="red"/></linearGradient>'
        '<linearGradient id="gradient" href="#colors"/>'
        '<rect id="shape" width="20" height="20" fill="url(#gradient)"/>'
        '</defs><use id="local-shape" xlink:href="#shape"/>'
        '<use id="external-shape" href="https://example.com/shapes.svg#shape"/>'
        '<a id="fragment-link" href="#shape"><text x="0" y="20">Fragment link</text></a></svg>'
        '<form action="https://example.com/"><button formaction="https://example.com/">Submit</button></form>',
        "Card content answer",
    ]))
    with TemporaryDirectory() as tmp:
        image = Path(tmp) / "50%.png"
        image.write_bytes(b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKHoAAAAASUVORK5CYII="
        ))
        package = genanki.Package(test_deck, media_files=[str(image)])
        package.write_to_file(str(Path(__file__).parents[1] / "tests" / "card-content.apkg"), timestamp=1764288000)


if __name__ == "__main__":
    main()
