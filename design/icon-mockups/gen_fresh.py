"""Fresh start: one simple white mark on the app's blue, the way the big social-app icons are built.

Each mark is drawn freely, then measured, scaled so its larger side is 56 % of the icon, and centred.
Writes fresh/<kind>-{circle,squircle,mono}.svg and fresh/lineup.png.
"""
import os
import subprocess
import sys
import tempfile

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

TOP, BOTTOM = "#5C9BFF", "#2C5FCC"  # seed blue #4C8DFF, lit from the top
GREEN = "#34D399"                   # the app's online green, used as the one accent
W = "#FFFFFF"
FOLDER = "140,172 226,172 254,202 372,202 372,360 140,360"


def folder(fill=W, extra=""):
    return (f'<polygon points="{FOLDER}" fill="{fill}" stroke="{fill}" stroke-width="36" '
            f'stroke-linejoin="round"{extra}/>')


def cut(mid, shapes):
    """A mask that removes `shapes` (drawn in black) from whatever uses it."""
    return (f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-512" y="-512" width="1536" height="1536">'
            f'<rect x="-512" y="-512" width="1536" height="1536" fill="#fff"/>{shapes}</mask>')


def arc(cx, cy, r, deg0, deg1, color, w):
    """Arc from angle deg0 to deg1, degrees clockwise from straight up."""
    import math
    a0, a1 = math.radians(deg0), math.radians(deg1)
    x0, y0 = cx + r * math.sin(a0), cy - r * math.cos(a0)
    x1, y1 = cx + r * math.sin(a1), cy - r * math.cos(a1)
    large = 1 if (deg1 - deg0) > 180 else 0
    return (f'<path d="M{x0:.1f},{y0:.1f} A{r},{r} 0 {large} 1 {x1:.1f},{y1:.1f}" fill="none" stroke="{color}" '
            f'stroke-width="{w}" stroke-linecap="round"/>')


def stroke(d, w, color=W):
    return (f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{w}" stroke-linecap="round" '
            'stroke-linejoin="round"/>')


# kind -> (mark, defs, note); every mark is white, the green is the only accent
M = {}

# a lowercase r with the online dot: a letter mark, like f, t or P
M["f01-r-dot"] = (stroke("M200,360 V252 A82,82 0 0 1 282,170 H300", 62)
                  + f'<circle cx="322" cy="334" r="34" fill="{GREEN}"/>', "",
                  "letter r + online dot")

# a bold geometric capital R
M["f02-R"] = (stroke("M196,364 V152 H280 A64,64 0 0 1 280,280 H196 M266,280 L334,364", 58), "",
              "capital R")

# a folder with an R cut out of it: the letter inside a shape, like f in a circle
M["f03-folder-R"] = (folder(extra=' mask="url(#c3)"'),
                     cut("c3", stroke("M226,334 V228 H270 A30,30 0 0 1 270,288 H226 M262,288 L296,334", 30, "#000")),
                     "folder with an R")

# a folder with signal arcs cut out of it
_sig = (f'<circle cx="256" cy="330" r="21" fill="#000"/>' + arc(256, 330, 64, -48, 48, "#000", 28)
        + arc(256, 330, 112, -44, 44, "#000", 28))
M["f04-folder-signal"] = (folder(extra=' mask="url(#c4)"'), cut("c4", _sig), "folder sending a signal")

# a folder with the green online dot in its corner, set in a gap
M["f05-folder-online"] = (f'<g mask="url(#c5)">{folder()}</g><circle cx="372" cy="202" r="40" fill="{GREEN}"/>',
                          cut("c5", '<circle cx="372" cy="202" r="60" fill="#000"/>'), "folder + online dot")

# a folder with an outward arrow cut out: open it from elsewhere
_arrow = stroke("M214,326 L298,242 M248,242 H298 V292", 32, "#000")
M["f06-folder-arrow"] = (folder(extra=' mask="url(#c6)"'), cut("c6", _arrow), "folder + outward arrow")

# a folder with a keyhole: private, only yours
_key = ('<circle cx="256" cy="262" r="30" fill="#000"/>'
        '<polygon points="240,276 272,276 282,330 230,330" fill="#000" stroke="#000" stroke-width="12" stroke-linejoin="round"/>')
M["f07-folder-key"] = (folder(extra=' mask="url(#c7)"'), cut("c7", _key), "folder + keyhole")

# folder drawn as a thick outline, the green dot inside
M["f08-folder-ring"] = (f'<polygon points="{FOLDER}" fill="none" stroke="{W}" stroke-width="40" stroke-linejoin="round"/>'
                        f'<circle cx="256" cy="282" r="34" fill="{GREEN}"/>', "", "folder outline + dot")

# a small folder as the source of a broadcast
_mini = "206,316 244,316 256,330 306,330 306,384 206,384"
M["f09-folder-broadcast"] = (
    f'<polygon points="{_mini}" fill="{W}" stroke="{W}" stroke-width="24" stroke-linejoin="round"/>'
    + arc(256, 340, 96, -46, 46, W, 36) + arc(256, 340, 164, -42, 42, W, 36), "", "folder broadcasting")

# two devices: a screen and a phone, the phone set off by a gap
_phone = '<rect x="300" y="214" width="96" height="164" rx="22"/>'
M["f10-devices"] = (
    f'<g mask="url(#c10)"><rect x="104" y="150" width="260" height="176" rx="26" fill="{W}"/>'
    f'<rect x="196" y="320" width="76" height="40" fill="{W}"/><rect x="164" y="352" width="140" height="28" rx="14" fill="{W}"/></g>'
    f'<rect x="300" y="214" width="96" height="164" rx="22" fill="{W}"/>',
    cut("c10", '<rect x="282" y="196" width="132" height="200" rx="38" fill="#000"/>'), "screen + phone")

# a phone with a folder cut out of its screen
_inner = "206,226 236,226 250,242 306,242 306,304 206,304"
M["f11-phone-folder"] = (
    f'<rect x="168" y="120" width="176" height="282" rx="40" fill="{W}" mask="url(#c11)"/>',
    cut("c11", f'<polygon points="{_inner}" fill="#000" stroke="#000" stroke-width="22" stroke-linejoin="round"/>'
               '<rect x="236" y="366" width="40" height="12" rx="6" fill="#000"/>'), "phone holding a folder")

# a folder with a pointer cut out: your files, driven from somewhere else
_cursor = ('<polygon points="228,226 228,338 256,312 274,350 298,340 280,302 318,300" fill="#000" '
           'stroke="#000" stroke-width="10" stroke-linejoin="round"/>')
M["f12-folder-pointer"] = (folder(extra=' mask="url(#c12)"'), cut("c12", _cursor), "folder + pointer")


def frame(body, defs, shape):
    clip = '<circle cx="256" cy="256" r="256"/>' if shape == "circle" else '<rect width="512" height="512" rx="116"/>'
    bg = ('<linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">'
          f'<stop offset="0" stop-color="{TOP}"/><stop offset="1" stop-color="{BOTTOM}"/></linearGradient>')
    fill = '<rect width="512" height="512" fill="url(#bg)"/>' if shape != "mono" else ""
    clip = clip if shape != "mono" else '<rect width="512" height="512"/>'
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
            f'<defs><clipPath id="cl">{clip}</clipPath>{bg}{defs}</defs>'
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
for kind, (mark, defs, _note) in M.items():
    x, y, w, h = bbox(mark, defs)
    k = SIZE / max(w, h)
    cx, cy = x + w / 2, y + h / 2
    placed = f'<g transform="translate(256,256) scale({k:.3f}) translate({-cx:.1f},{-cy:.1f})">{mark}</g>'
    for shape in ("circle", "squircle"):
        open(os.path.join(OUT, f"{kind}-{shape}.svg"), "w").write(frame(placed, defs, shape))
    mono = placed.replace(W, "#111111").replace("#fff\"", "#111111\"").replace(GREEN, "#111111")
    open(os.path.join(OUT, f"{kind}-mono.svg"), "w").write(frame(mono, defs, "mono"))
    print(f"{kind}: ink {w}x{h}, scale {k:.2f}")

subprocess.run(["magick", "montage", *sorted(os.path.join(OUT, f) for f in os.listdir(OUT) if f.endswith("-circle.svg")),
                "-tile", "6x", "-geometry", "150x150+24+24", "-background", "#FFFFFF",
                os.path.join(OUT, "lineup.png")], check=True)
print(len(M))
