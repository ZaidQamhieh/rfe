"""Ten variants of fresh concept f01 (lowercase r + green online dot), same art direction:
one flat white mark on the seed-blue gradient, the green used once.

Writes rdot/<kind>-{circle,squircle,mono}.svg and rdot/lineup.png.
"""
import math
import os
import subprocess
import sys
import tempfile

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

BLUE = ("#5C9BFF", "#2C5FCC")
VIOLET = ("#4C8DFF", "#8A7AF0")  # seed blue into the app's accent violet #9B87F5
GREEN = "#34D399"
W = "#FFFFFF"


def stroke(d, w, color=W, cap="round", join="round"):
    return (f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{w}" stroke-linecap="{cap}" '
            f'stroke-linejoin="{join}"/>')


def dot(cx, cy, r, color=GREEN):
    return f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{color}"/>'


def cut(mid, shapes):
    return (f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-512" y="-512" width="1536" height="1536">'
            f'<rect x="-512" y="-512" width="1536" height="1536" fill="#fff"/>{shapes}</mask>')


# the r of f01: stem, shoulder (radius 82), short arm; stroke 62, so the stem's foot sits at y 391
R = "M200,360 V252 A82,82 0 0 1 282,170 H300"
M = {}  # kind -> (mark, defs, background, note)

# 1 refined: dot sits on the stem's baseline and is sized to the stroke
M["r01-refined"] = (stroke(R, 62) + dot(318, 357, 34), "", BLUE, "dot on the baseline, sized to the stroke")

# 2 bold: heavier stroke, bigger dot, tighter shoulder
M["r02-bold"] = (stroke("M200,356 V258 A72,72 0 0 1 272,186 H292", 82) + dot(326, 356, 41), "", BLUE,
                 "heavier, like a display letter")

# 3 the dot ends the arm: the r reaches out and the light is at its tip
M["r03-arm-dot"] = (stroke("M200,360 V252 A82,82 0 0 1 282,170 H262", 62) + dot(358, 170, 34), "", BLUE,
                    "dot at the end of the arm")

# 4 a short stem and one wide arc: the r drawn as a single signal curve
M["r04-signal"] = (stroke("M196,392 V330 A114,114 0 0 1 310,216", 62) + dot(318, 350, 32), "", BLUE,
                   "shoulder = signal around the dot")

# 5 cut terminals: flat ends instead of round, a sharper letter
M["r05-cut"] = (stroke("M200,392 V252 A82,82 0 0 1 282,170 H316", 62, cap="butt") + dot(330, 360, 32), "", BLUE,
                "flat terminals")

# 6 chunky: the shoulder is a filled quarter ring, like a heavy slab letter
_ring = "M160,384 V250 A120,120 0 0 1 280,130 H300 V202 H280 A48,48 0 0 0 232,250 V384 Z"
M["r06-chunky"] = (f'<path d="{_ring}" fill="{W}" stroke="{W}" stroke-width="18" stroke-linejoin="round"/>'
                   + dot(338, 354, 39), "", BLUE, "filled quarter-ring shoulder")

# 7 terminal prompt: r followed by a green block cursor
M["r07-cursor"] = (stroke(R, 62) + f'<rect x="296" y="296" width="52" height="95" rx="12" fill="{GREEN}"/>', "", BLUE,
                   "r + cursor block")

# 8 slanted: the r leans forward, a sense of movement (transfer)
M["r08-slanted"] = (f'<g transform="translate(256,280) skewX(-12) translate(-256,-280)">{stroke(R, 62)}</g>'
                    + dot(304, 357, 34), "", BLUE, "forward-leaning r")

# 9 badge: a bigger dot on the arm's end, set off by a gap like a status badge
M["r09-badge"] = (f'<g mask="url(#b9)">{stroke(R, 62)}</g>' + dot(318, 178, 46), cut("b9", dot(318, 178, 66, "#000")),
                  BLUE, "status badge on the arm")

# 10 the refined mark on blue running into the app's accent violet
M["r10-violet"] = (stroke(R, 62) + dot(318, 357, 34), "", VIOLET, "refined, blue-to-violet background")


def frame(body, defs, shape, bg):
    clip = {"circle": '<circle cx="256" cy="256" r="256"/>', "squircle": '<rect width="512" height="512" rx="116"/>',
            "mono": '<rect width="512" height="512"/>'}[shape]
    grad = ('<linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">'
            f'<stop offset="0" stop-color="{bg[0]}"/><stop offset="1" stop-color="{bg[1]}"/></linearGradient>')
    fill = '<rect width="512" height="512" fill="url(#bg)"/>' if shape != "mono" else ""
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
            f'<defs><clipPath id="cl">{clip}</clipPath>{grad}{defs}</defs>'
            f'<g clip-path="url(#cl)">{fill}{body}</g></svg>')


def bbox(body, defs):
    with tempfile.TemporaryDirectory() as d:
        s, png = os.path.join(d, "g.svg"), os.path.join(d, "g.png")
        open(s, "w").write('<svg xmlns="http://www.w3.org/2000/svg" viewBox="-256 -256 1024 1024" width="1024" height="1024">'
                           f"<defs>{defs}</defs>{body}</svg>")
        subprocess.run(["rsvg-convert", "-o", png, s], check=True)
        g = subprocess.run(["magick", png, "-alpha", "extract", "-format", "%@", "info:"],
                           check=True, capture_output=True, text=True).stdout
    wh, x, y = g.split("+")
    w, h = map(int, wh.split("x"))
    return int(x) - 256, int(y) - 256, w, h


SIZE = 0.56 * 512
for kind, (mark, defs, bg, _note) in M.items():
    x, y, w, h = bbox(mark, defs)
    k = SIZE / max(w, h)
    cx, cy = x + w / 2, y + h / 2
    placed = f'<g transform="translate(256,256) scale({k:.3f}) translate({-cx:.1f},{-cy:.1f})">{mark}</g>'
    for shape in ("circle", "squircle"):
        open(os.path.join(OUT, f"{kind}-{shape}.svg"), "w").write(frame(placed, defs, shape, bg))
    mono = placed.replace(W, "#111111").replace(GREEN, "#111111")
    open(os.path.join(OUT, f"{kind}-mono.svg"), "w").write(frame(mono, defs, "mono", bg))
    print(f"{kind}: ink {w}x{h}, scale {k:.2f}")

subprocess.run(["magick", "montage", *sorted(os.path.join(OUT, f) for f in os.listdir(OUT) if f.endswith("-circle.svg")),
                "-tile", "5x", "-geometry", "150x150+24+24", "-background", "#FFFFFF",
                os.path.join(OUT, "lineup.png")], check=True)
print(len(M))
