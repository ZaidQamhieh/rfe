"""Build index.html: every mockup large and at three app-icon sizes."""
import glob
import html
import os


def card(path):
    name = os.path.basename(path)[:-4]
    sm = "".join(f'<img src="{path}" width="{w}">' for w in (64, 40, 24))
    return f'<figure><img class="big" src="{path}"><div class="sm">{sm}</div><figcaption>{html.escape(name)}</figcaption></figure>'


def research_card(kind, base="research"):
    b = f"{base}/{kind}"
    sm = "".join(f'<img src="{b}-{m}.svg" width="{w}">' for m in ("dark", "light") for w in (48, 24))
    tests = (
        f'<span title="one colour"><img src="{b}-mono.svg" width="56"></span>'
        f'<span title="grayscale"><img src="{b}-dark.svg" width="56" style="filter:grayscale(1)"></span>'
        f'<span title="busy background" class="photo"><img src="{b}-light.svg" width="40"></span>'
        f'<span title="Android circle, safe zone"><img src="{b}-adaptive.svg" width="56"></span>'
    )
    ctx = "".join(f'<img class="ctx" src="{b}-context-{m}.png">' for m in ("dark", "light") if os.path.exists(f"{b}-context-{m}.png"))
    return (
        f'<figure class="r"><div class="pair"><img class="big" src="{b}-dark.svg"><img class="big" src="{b}-light.svg"></div>'
        f'<div class="sm">{sm}</div><div class="tests">{tests}</div>{ctx}<figcaption>{html.escape(kind)}</figcaption></figure>'
    )


def fresh_card(kind, base="fresh"):
    b = f"{base}/{kind}"
    sm = "".join(f'<img src="{b}-{m}.svg" width="{w}">' for m in ("circle", "squircle") for w in (48, 24))
    return (
        f'<figure class="r"><div class="pair"><img class="big" src="{b}-circle.svg"><img class="big" src="{b}-squircle.svg"></div>'
        f'<div class="sm">{sm}</div><div class="tests"><span title="one colour"><img src="{b}-mono.svg" width="56"></span>'
        f'<span title="busy background" class="photo"><img src="{b}-squircle.svg" width="40"></span></div>'
        f'<figcaption>{html.escape(kind)}</figcaption></figure>'
    )


def fresh_section():
    kinds = sorted({os.path.basename(p)[:-11] for p in glob.glob("fresh/*-circle.svg")})
    return (
        "<h2>Fresh start: one simple white mark on the app blue</h2>"
        '<p class="note">Built like the big social-app icons: a solid colour, one filled white mark at about 56 % of the icon, '
        "no depth. The green is the app's online colour, used once at most.</p>"
        '<img src="fresh/lineup.png" style="max-width:900px;width:100%;border-radius:12px;margin-bottom:28px">'
        f'<div class="grid rg">{"".join(fresh_card(k) for k in kinds)}</div>'
    )


def key_section():
    kinds = sorted({os.path.basename(p)[:-11] for p in glob.glob("key/*-circle.svg")})
    return ("<h2>The key and the open ring in black and white</h2>"
            '<img src="key/lineup.png" style="max-width:1000px;width:100%;border-radius:12px;margin-bottom:28px">'
            f'<div class="grid rg">{"".join(fresh_card(k, "key") for k in kinds)}</div>')


def art_section():
    kinds = sorted({os.path.basename(p)[:-11] for p in glob.glob("art/*-circle.svg")})
    return ("<h2>Ten new marks in f01's art direction</h2>"
            '<img src="art/lineup.png" style="max-width:900px;width:100%;border-radius:12px;margin-bottom:28px">'
            f'<div class="grid rg">{"".join(fresh_card(k, "art") for k in kinds)}</div>')


def rdot_section():
    kinds = sorted({os.path.basename(p)[:-11] for p in glob.glob("rdot/*-circle.svg")})
    return (
        "<h2>Ten variants of f01 (r + online dot), same art direction</h2>"
        '<img src="rdot/lineup.png" style="max-width:900px;width:100%;border-radius:12px;margin-bottom:28px">'
        f'<div class="grid rg">{"".join(fresh_card(k, "rdot") for k in kinds)}</div>'
    )


def designers_section():
    kinds = sorted({os.path.basename(p)[:-9] for p in glob.glob("designers/*-dark.svg")})
    return (
        "<h2>Built the way human icon designers work (RESEARCH.md, first section)</h2>"
        '<p class="note">Solid drives with a flat top and a darker front, the LED on the drive front, one blue ramp. '
        "Same tests as below, plus each icon in a home-screen row between ordinary app icons.</p>"
        f'<div class="grid rg">{"".join(research_card(k, "designers") for k in kinds)}</div>'
    )


def research_section():
    kinds = sorted({os.path.basename(p)[:-9] for p in glob.glob("research/*-dark.svg")})
    return (
        "<h2>Built from the research (RESEARCH.md)</h2>"
        '<p class="note">Each card: dark and light; 48 and 24 px; then the tests: one colour (themed icon, print), '
        "grayscale, on a busy background, and the Android circle with the mark inside the safe zone.</p>"
        f'<div class="grid rg">{"".join(research_card(k) for k in kinds)}</div>'
    )


def section(title, paths):
    return f'<h2>{title}</h2><div class="grid">{"".join(card(p) for p in paths)}</div>'


page = (
    '<!doctype html><meta charset="utf-8"><title>RFE icon mockups</title><style>'
    "body{margin:0;background:#0B0C10;color:#C8CCD8;font:15px/1.4 system-ui,sans-serif;padding:32px}"
    "h2{font-weight:600;font-size:18px;margin:8px 0 20px}"
    ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:28px 12px;margin-bottom:48px}"
    "figure{margin:0;display:flex;flex-direction:column;align-items:center;gap:10px}"
    ".big{width:160px;height:160px}.sm{display:flex;align-items:flex-end;gap:12px;height:64px}"
    "figcaption{font-size:13px}"
    ".rg{grid-template-columns:repeat(auto-fill,minmax(360px,1fr))}.pair{display:flex;gap:12px}"
    ".r .sm{height:48px}.tests{display:flex;gap:12px;align-items:center}"
    ".tests span{width:64px;height:64px;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:8px}"
    ".tests .photo{background:url(research/photo-bg.png) center/cover}"
    ".ctx{width:348px;border-radius:6px}.note{margin:-8px 0 20px;color:#8A90A0;max-width:70ch}</style>"
    + key_section()
    + art_section()
    + rdot_section()
    + fresh_section()
    + designers_section()
    + research_section()
    + section("Green LED, single-tone layers", sorted(glob.glob("led/*.svg")))
    + section("Green LED, single-tone layers with a soft shadow on the lower layer", sorted(glob.glob("led-shadow/*.svg")))
    + section("Chosen icon with more detail (d0 = current)", sorted(glob.glob("detail/*.svg")))
    + section("Seed blue, glyph at 1.0x / 1.15x / 1.3x / 1.45x", sorted(glob.glob("blues-sizes/*.svg")))
    + section("Every blue with the glyph at 1.3x", sorted(glob.glob("blues-big/*.svg")))
    + section("Mockup 13 in different blues: dark on black, light on white", sorted(glob.glob("blues/*.svg")))
    + section("Mockup 13 in candidate app schemes: light and dark pairs", sorted(glob.glob("schemes/*.svg")))
    + section("Mockup 13, ten variants (last one is the original)", sorted(glob.glob("v13/*.svg")) + ["13-signal-stack.svg"])
    + section("All 30 first-round mockups", sorted(glob.glob("[0-9][0-9]-*.svg")))
    + section("Mockup 12 variants (made by mistake, kept for reference)", sorted(glob.glob("v12/*.svg")))
)
with open("index.html", "w") as f:
    f.write(page)
