"""Copy the pinned public Doodle Jazz player into Keeper."""

import argparse
import io
import json
from pathlib import Path
import re
import subprocess
import zipfile


REVISION = "16d8fb49763851e25b6a78c70d89c52359976025"
ICON_REVISION = "9878c223a6dcb5a8e71071396833f98abc0a59c4"
ICONS = ["apple-touch-icon.png", "doodle-jazz-favicon.png"]
ROOT = Path(__file__).resolve().parents[1] / "keeper"
PLAYER = ROOT / "public" / "jazz"
MODULES = """
    core.mjs dot-amp-tone.mjs dot-collision-audio.mjs dot-effects-dsp.mjs
    dot-mushroom-dsp.mjs dot-mushroom-motion.mjs dot-studio-dsp.mjs dot-wave-export.mjs
    jazz-acoustic.mjs jazz-announcer.mjs jazz-audio-path.mjs jazz-band-ui.mjs
    jazz-broadcast.mjs jazz-buffer-output.mjs jazz-buffer-worker.mjs jazz-chad.mjs
    jazz-core.mjs jazz-dot-voices.mjs jazz-drum-sounds.mjs jazz-genres.mjs
    jazz-library.mjs jazz-name-contract.mjs jazz-player.mjs jazz-radio-contract.mjs
    jazz-scat.mjs jazz-settings.mjs jazz-share.mjs jazz-station-link.mjs
    jazz-stations.mjs jazz-voice-worker.mjs jazz-worklet.mjs listener-analytics.mjs
    mushroom-core.mjs
"""
BEATMAP = """
    amp-tone.js band-beatmap.mjs beatbox-dsp.js drum-dsp.js drum-program.js
    effects-dsp.js live-project.mjs midi-io.js render-request.mjs render-worker.mjs
    render.mjs studio-dsp.js wave-library.js
"""
PAGES = "index.html LICENSE jazz-theme.css jazz.css jazz-controls.css jazz-stage.css".split()
GENRES = "bebop blues bossa cool funk latin manouche modal polka secondline swing waltz".split()
SOUNDS = "bass drums piano sax".split()
ASSETS = (
    PAGES + MODULES.split() + [f"beatmap/{name}" for name in BEATMAP.split()]
    + [f"genre-art/{name}.jpg" for name in GENRES]
    + [f"sounds/{name}.flac" for name in SOUNDS] + ["sounds/README.md"]
)


def adapt_page(source):
    head, body = source.split("</head>", maxsplit=1)
    head = "\n".join(line for line in head.split("\n") if 'rel="canonical"' not in line)
    head = re.sub(r'<link rel="icon"[^>]*>',
        '<link rel="icon" type="image/png" sizes="64x64" href="./doodle-jazz-favicon.png">\n'
        '<link rel="apple-touch-icon" href="./apple-touch-icon.png">', head, count=1)
    head = re.sub(r'(href="\./jazz(?:-controls)?\.css\?v=[^"]+)(")', r'\1-icon\2', head)
    body = re.sub(r'<div class="brand"><svg\b.*?</svg>',
        '<div class="brand"><img class="brand-icon" src="./doodle-jazz-favicon.png" width="39" height="39" alt="">',
        body, count=1)
    news = body.index('  <details class="android-hide"><summary>Listener counts')
    body = body[:news] + body[body.index("</details>", news) + len("</details>"):]
    body = body.replace(
        '<script type="module" src="./jazz-player.mjs?v=33"></script>',
        '<script type="module" src="./keeper-host.mjs"></script>',
    )
    body = body.replace(
        '<a id="tip-creator"',
        '<a class="controls-link" href="../">Keeper</a>\n    <a id="tip-creator"',
    )
    body = body.replace(
        'href="https://github.com/moswald14/doodle-jazz/tree/main/sounds"',
        'href="./sounds/README.md"',
    )
    if './keeper-host.mjs' not in body:
        raise ValueError("Review the Keeper entry point in the new Jazz page.")
    return head + "</head>" + body


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("website", type=Path, help="Local checkout of moswald14/doodle-jazz")
    args = parser.parse_args()
    archive = subprocess.check_output(
        ["git", "-C", str(args.website), "archive", "--format=zip", REVISION, *ASSETS],
    )
    artwork = subprocess.check_output(
        ["git", "-C", str(args.website), "archive", "--format=zip", ICON_REVISION, *ICONS],
    )
    with zipfile.ZipFile(io.BytesIO(archive)) as source, zipfile.ZipFile(io.BytesIO(artwork)) as icons:
        for name in ASSETS + ICONS:
            content = icons.read(name) if name in ICONS else source.read(name)
            if Path(name).suffix not in {".flac", ".jpg", ".png"}:
                content = content.replace(b"\r\n", b"\n")
            if name in {"jazz.css", "jazz-controls.css"}:
                content = content.replace(b".brand svg", b".brand-icon")
            if name == "index.html":
                content = adapt_page(content.decode("utf-8")).encode("utf-8")
            if name == "jazz-player.mjs":
                # Shared URLs must never contain a Home Assistant ingress session.
                source_line = b"const shareAddress = android ? 'https://moswald14.github.io/doodle-jazz/' : location.href;"
                if source_line not in content:
                    raise ValueError("Review the public settings-link destination.")
                content = content.replace(source_line, b"const shareAddress = 'https://moswald14.github.io/doodle-jazz/';")
            if name == "jazz-stations.mjs":
                marker = b"  return {\n    hasAlternate: name =>"
                if marker not in content:
                    raise ValueError("Review the saved station list adapter.")
                content = content.replace(marker, b"  return {\n    rotationCodes: () => readStations().slice(-20).map(entry => entry.code),\n    hasAlternate: name =>")
            destination = PLAYER / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(content)
    config = "// Keeper broadcasts obtain their news and voice on the Pi.\n"
    config += "export const jazzNewsFeed = '';\nexport const jazzSponsor = null;\n"
    (PLAYER / "jazz-site-config.mjs").write_text(config, encoding="utf-8", newline="\n")
    paths = sorted(ASSETS + ICONS + ["jazz-site-config.mjs", "keeper-host.mjs", "keeper-radio.mjs"])
    manifest = "// Generated by scripts/vendor-jazz.py.\n"
    manifest += f"export const jazzPlayerRevision = '{REVISION}';\n"
    manifest += f"export const jazzPlayerFiles = {json.dumps(paths, indent=2)};\n"
    (ROOT / "jazz-player-assets.mjs").write_text(manifest, encoding="utf-8", newline="\n")
    inventory = ROOT / "pi" / "runtime-files.txt"
    entries = [name for name in inventory.read_text(encoding="utf-8").splitlines()
               if not name.startswith("public/jazz/") and name != "jazz-player-assets.mjs"]
    entries += ["jazz-player-assets.mjs", *(f"public/jazz/{name}" for name in paths)]
    inventory.write_text("\n".join(entries) + "\n", encoding="utf-8", newline="\n")
    print(f"Copied {len(ASSETS)} Jazz files from {REVISION[:12]}.")


if __name__ == "__main__":
    main()
