"""The key (a02) and the open ring (a04) in black and white: no blue, no green. Writes key/<kind>-{circle,squircle,mono}.svg and key/lineup.png."""
import os
import subprocess

src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen_rdot.py")).read()
exec(src.split("# the r of f01")[0])
exec("def frame(" + src.split("def frame(")[1].split("SIZE = ")[0])

BLACK, INK = "#000000", "#111111"


def key(color, centre=True):
    """The a02 key; centre=False leaves the bow hollow."""
    return (f'<circle cx="196" cy="196" r="66" fill="none" stroke="{color}" stroke-width="48"/>'
            + stroke("M246,246 L364,364 M330,330 L362,298 M296,296 L318,274", 48, color)
            + (dot(196, 196, 24, color) if centre else ""))


def orbit(color, dotted=True):
    """The a04 open ring; dotted=False drops the dot from the gap."""
    def at(deg):
        a = math.radians(deg)
        return round(256 + 110 * math.sin(a), 1), round(256 - 110 * math.cos(a), 1)
    (x0, y0), (x1, y1) = at(92), at(358)
    ring = (f'<path d="M{x0},{y0} A110,110 0 1 1 {x1},{y1}" fill="none" stroke="{color}" stroke-width="52" '
            'stroke-linecap="round"/>')
    return ring + (dot(*at(45), 34, color) if dotted else "")


# kind -> (mark, background (top, bottom), note)
M = {
    "k01-white-on-black": (key(W), (BLACK, BLACK), "white key on black"),
    "k02-white-on-black-hollow": (key(W, False), (BLACK, BLACK), "white key on black, empty bow"),
    "k03-white-on-graphite": (key(W), ("#3A3A3A", "#0E0E0E"), "white key on a soft graphite fall"),
    "k04-black-on-white": (key(INK), ("#FFFFFF", "#FFFFFF"), "black key on white"),
    "k05-black-on-white-hollow": (key(INK, False), ("#FFFFFF", "#FFFFFF"), "black key on white, empty bow"),
    "k06-black-on-paper": (key(INK), ("#FFFFFF", "#E2E2E2"), "black key on a soft paper fall"),
    "o01-white-on-black": (orbit(W), (BLACK, BLACK), "white ring on black"),
    "o02-white-on-graphite": (orbit(W), ("#3A3A3A", "#0E0E0E"), "white ring on a soft graphite fall"),
    "o03-black-on-white": (orbit(INK), ("#FFFFFF", "#FFFFFF"), "black ring on white"),
    "o04-black-on-paper": (orbit(INK), ("#FFFFFF", "#E2E2E2"), "black ring on a soft paper fall"),
}

SIZE = 0.56 * 512
for kind, (mark, bg, _note) in M.items():
    x, y, w, h = bbox(mark, "")
    k = SIZE / max(w, h)
    cx, cy = x + w / 2, y + h / 2
    place = lambda m: f'<g transform="translate(256,256) scale({k:.3f}) translate({-cx:.1f},{-cy:.1f})">{m}</g>'
    for shape in ("circle", "squircle"):
        open(os.path.join(OUT, f"{kind}-{shape}.svg"), "w").write(frame(place(mark), "", shape, bg))
    open(os.path.join(OUT, f"{kind}-mono.svg"), "w").write(frame(place(mark.replace(W, INK)), "", "mono", bg))

subprocess.run(["magick", "montage", "-background", "none", *sorted(os.path.join(OUT, f) for f in os.listdir(OUT) if f.endswith("-squircle.svg")),
                "-tile", "6x", "-geometry", "150x150+24+24", "-background", "#9A9A9A",
                os.path.join(OUT, "lineup.png")], check=True)
print(len(M))
