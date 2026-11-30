"""Regenerate the review media fixture with genanki==0.13.1."""

import wave
from hashlib import sha1
from math import pi, sin
from pathlib import Path
from struct import pack
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo

import genanki


class SvgLatexModel(genanki.Model):
    def to_json(self, timestamp: float, deck_id):
        return {**super().to_json(timestamp, deck_id), "latexsvg": True}


def main() -> None:
    model = SvgLatexModel(
        1987290082,
        "Web Anki media and templates",
        fields=[{"name": name} for name in ("Unused", "Title", "Diagram", "Sound", "Explanation")],
        templates=[
            {
                "name": "Optional",
                "qfmt": "{{Unused}}",
                "afmt": "{{FrontSide}}",
            },
            {
                "name": "Diagram",
                "qfmt": '{{#Diagram}}<article><h2>{{Title}}</h2><div class="figure">{{Diagram}}'
                '<div>Find the hypotenuse <b>\\(<br>c\\)</b>.<div class="listen">{{Sound}}</div></div>'
                '<div id="script-result"></div>'
                '<script>document.getElementById("script-result").textContent = '
                'typeof fetch === "undefined" && typeof localStorage === "undefined" '
                '? "Template script ran in isolation" : "Unexpected browser API";</script>'
                '</div></article>{{/Diagram}}',
                "afmt": '{{FrontSide}}<div class="solution">{{Explanation}}</div>',
            },
        ],
        css=".card2 {font: 17px system-ui; color: #202e54; margin: 16px 24px;} "
        "#qa {max-width: 550px; margin: auto;} "
        "h2 {margin: 0 0 8px; font-size: 24px;} "
        ".figure {display: flex; flex-wrap: wrap; align-items: center; gap: 8px 20px;} "
        ".diagram {width: 225px; height: 120px;} "
        ".listen {margin-top: 8px;} "
        "audio {height: 40px;} "
        ".solution {margin-top: 12px; padding: 10px 14px; border-radius: 8px; background: #eff4ff;} "
        ".latex {width: 24px; height: 24px; vertical-align: middle;}",
    )
    deck = genanki.Deck(1702376676, "Media · Geometry")
    deck.add_note(genanki.Note(model=model, fields=[
        "",
        "The Pythagorean theorem",
        '<img class="diagram" src="right triangle.svg" alt="Right triangle with sides 3 and 4">',
        "[sound:geometry tone.wav]"
        "<!-- [sound:geometry tone.wav] -->"
        '<span hidden>[sound:geometry tone.wav]</span>'
        '<span style="display:none">[sound:geometry tone.wav]</span>',
        r"Square the legs, then take the square root: \[c=<br />\sqrt{3^2+4^2}=5\]"
        r"<br>Legacy LaTeX image: [$]5[/$]"
        r'<div class="unclosed-math">\(unfinished<br>\(x^2\)</div>'
        r'<div class="invalid-math">\(\gdef\ankileaked{z}\notacommand<br>x\)</div>'
        r'<div class="macro-math"><span>\(\gdef\ankifirst{x}\newcommand{\ankisecond}{y}\)</span>'
        r"\[\ankifirst<br>+\ankisecond\]</div>"
        r'<div class="leaked-macro">\[\ankileaked<br>+1\]</div>'
        r'<div class="physics-math">\[\dv{x}{t}\]</div>'
        r"[anki:tts lang=en_US speed=1.2]The hypotenuse is five.[/anki:tts]",
    ]))
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        chart = folder / "right triangle.svg"
        chart.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="225" height="120" viewBox="0 0 225 120">'
            '<rect width="225" height="120" rx="10" fill="#edf3ff"/>'
            '<path d="M57 18v75h113z" fill="#ccdafe" stroke="#405eb6" stroke-width="3"/>'
            '<path d="M57 82h11v11" fill="none" stroke="#405eb6" stroke-width="2"/>'
            '<g fill="#202e54" font-family="sans-serif" font-size="16">'
            '<text x="37" y="61">3</text><text x="110" y="112">4</text>'
            '<text x="120" y="51">c</text></g></svg>',
            encoding="utf-8",
        )
        tone = folder / "geometry tone.wav"
        with wave.open(str(tone), "wb") as stream:
            rate = 8000
            stream.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            stream.writeframes(b"".join(
                pack("<h", int(4000 * (1 - i / rate) * sin(2 * pi * 440 * i / rate)))
                for i in range(rate)
            ))
        latex = folder / f"latex-{sha1(b'$5$').hexdigest()}.svg"
        latex.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24">'
            '<text x="6" y="19" font-family="serif" font-size="22">5</text></svg>',
            encoding="utf-8",
        )
        package = genanki.Package(deck, media_files=[str(chart), str(tone), str(latex)])
        generated = folder / "media-template.apkg"
        package.write_to_file(str(generated), timestamp=1764288000)
        output = Path(__file__).parents[1] / "tests" / generated.name
        with ZipFile(generated) as source, ZipFile(output, "w") as target:
            for entry in source.namelist():
                target.writestr(ZipInfo(entry), source.read(entry))


if __name__ == "__main__":
    main()
