"""Regenerate tests/deck-review.apkg with genanki==0.13.1."""

import math
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import wave

import genanki


def main() -> None:
    model = genanki.Model(
        1987290082,
        "Web Anki typed answers and hints",
        fields=[{"name": name} for name in ("Front", "Back", "Hint")],
        templates=[
            {"name": "Typed", "qfmt": "{{Front}}<p>{{hint:Hint}}</p>{{type:Back}}",
             "afmt": "{{FrontSide}}<hr id=answer>{{type:Back}}"},
            {"name": "Reverse", "qfmt": "Reverse: {{Back}}", "afmt": "{{FrontSide}}<hr id=answer>{{Front}}"},
        ],
        css=".card { font: 22px system-ui; text-align: center; color: #263353; } "
        "hr { border: 0; border-top: 1px solid #dfe6f1; margin: 20px auto; max-width: 340px; }",
    )
    typed = genanki.Deck(1702376676, "Languages::Japanese")
    typed.add_note(genanki.Note(model=model, fields=[
        'What is the capital of Japan?'
        '<details><summary>Question audio [sound:review-tone.wav]</summary>Audio description</details>'
        '<script>parent.document.title = "Script ran"</script>'
        '<span onclick="parent.document.title = \'Script ran\'"></span>',
        "Tokyo", 'It begins with T. <span hidden>[sound:review-tone.wav]</span>',
    ], tags=["capitals"]))

    punctuation = genanki.Deck(1702376678, "Typed punctuation")
    punctuation.add_note(genanki.Note(model=model, fields=[
        "Type the example markup.", "&lt;b&gt;Markup&lt;/b&gt; &amp; text", "",
    ]))

    latex = genanki.Deck(1702376679, "Typed LaTeX")
    latex.add_note(genanki.Note(model=model, fields=[
        r"Type the example LaTeX. <p>\(x+1\)</p>", r"[latex]\frac{1}{2}[/latex]", "",
    ]))

    basic = genanki.Model(
        1987290083,
        "Web Anki deck count test",
        fields=[{"name": "Front"}, {"name": "Back"}],
        templates=[{"name": "Basic", "qfmt": "{{Front}}", "afmt": "{{Back}}"}],
    )
    capped = genanki.Deck(1702376677, "Languages::Spanish")
    for index in range(25):
        capped.add_note(genanki.Note(model=basic, fields=[f"Spanish question {index + 1}", f"Spanish answer {index + 1}"]))

    with TemporaryDirectory() as tmp:
        tone = Path(tmp) / "review-tone.wav"
        rate = 8000
        with wave.open(str(tone), "wb") as output:
            output.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            output.writeframes(b"".join(
                struct.pack("<h", int(6000 * math.sin(2 * math.pi * 440 * i / rate))) for i in range(rate)
            ))
        package = genanki.Package([typed, capped, punctuation, latex], media_files=[str(tone)])
        package.write_to_file(str(Path(__file__).parents[1] / "tests" / "deck-review.apkg"), timestamp=1764288000)


if __name__ == "__main__":
    main()
