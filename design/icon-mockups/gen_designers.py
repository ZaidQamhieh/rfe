"""The chosen icon redrawn the way working icon designers build marks (see RESEARCH.md, "How human designers work").

Drives are solid objects with a flat top and a darker front (GNOME HIG, Pika Backup); the LED sits on the
front of the top drive like a real drive light; colours come from one blue ramp. Writes
designers/<kind>-{dark,light,mono,adaptive}.svg and designers/<kind>-context-{dark,light}.png.
"""
import base64
import math
import os
import subprocess
import sys
import tempfile

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

TOP = "0,-82 96,-32 0,18 -96,-32"
SX, SY, S = 256, 310, 0.78
CX, CY = 256, 234
K = 1.45
GY = 254

# one blue ramp, darkest to lightest; the seed #4C8DFF is the app's Lumen seed
R = ["#13285C", "#1A3A80", "#2350B0", "#2C5FCC", "#3B76E8", "#4C8DFF", "#7AABFF", "#A9C4FF", "#D6E4FF"]
PAL = {
    "dark": dict(bg="#000000", face=R[5], front=R[3], lface=R[3], lfront=R[1], arc1=R[5], arc2=R[3],
                 led="#34D399", ledrim="#0B3D2B", rim=R[7], l2front=R[0]),
    "light": dict(bg="#FFFFFF", face=R[3], front=R[1], lface=R[7], lfront=R[6], arc1=R[3], arc2=R[7],
                  led="#16C784", ledrim="#0B4D35", rim=R[6], l2front=R[5]),
    "mono": dict(bg="none", **{k: "#111111" for k in ("face", "front", "lface", "lfront", "arc1", "arc2", "led", "ledrim", "rim", "l2front")}),
}

KINDS = {
    # the base: two solid drives (top + front), a gap between them, LED on the front, two arcs
    "g1-solid-drives": dict(),
    # nightlight: a thin light rim on the top drive's front edge, so blue reads on black (Steiner, Vinyl review)
    "g2-edge-light": dict(rim=True),
    # fewer elements: one arc, bigger drives, fills the space (open, thin marks look small)
    "g3-one-arc": dict(arcs=1, big=True),
    # three drives, like Pika Backup's disc stack
    "g4-three-drives": dict(drives=3),
    # Google 2026 / Huawei: a soft analogous gradient, "softly, like seasoning"
    "g5-soft-gradient": dict(grad=True, rim=True),
    # inverted (Rudberg tested this): blue tile, light mark
    "g6-blue-tile": dict(tile=True),
    # signal from the LED itself: the arcs start at the drive light
    "g7-led-signal": dict(ledsig=True),
    # best of the above: solid drives, edge light, one-hue ramp, LED, two arcs, slightly heavier
    "g8-combined": dict(rim=True, heavy=True),
}

D = 16      # front thickness (local units); GNOME: front no taller than 4 px at 128
GAP = 9     # empty space between the drives
STEP = 50   # vertical distance between drives


def poly(fill, dy=0, w=40, extra=""):
    return (f'<polygon points="{TOP}" transform="translate(0,{dy})" fill="{fill}" stroke="{fill}" '
            f'stroke-width="{w}" stroke-linejoin="round"{extra}/>')


def arc(cx, cy, r, color, w, deg=48):
    a = math.radians(deg)
    x0, y0 = cx - r * math.sin(a), cy - r * math.cos(a)
    return (f'<path d="M{x0:.1f},{y0:.1f} A{r},{r} 0 0 1 {cx + r * math.sin(a):.1f},{y0:.1f}" fill="none" '
            f'stroke="{color}" stroke-width="{w}" stroke-linecap="round"/>')


def led_on_front(p, x=50):
    """A drive light on the front band of the top drive, at horizontal offset x (right half)."""
    # middle of the front band: the face's lower-right edge (offset by half the 40 stroke) plus half the front
    y = 18 - 50 * x / 96 + 20 / math.cos(math.atan2(50, 96)) + D / 2
    ang = math.degrees(math.atan2(-50, 96))
    return (f'<g transform="translate({x},{y:.1f}) rotate({ang:.1f})">'
            f'<rect x="-15" y="-6.5" width="30" height="13" rx="6.5" fill="{p["ledrim"]}"/>'
            f'<rect x="-11" y="-3.5" width="22" height="7" rx="3.5" fill="{p["led"]}"/></g>')


def glyph(p, o, uid):
    drives = o.get("drives", 2)
    w = 46 if o.get("heavy") else 40
    step = STEP if drives == 2 else 40
    out, defs = [], []
    # drives from the bottom up; each lower drive is cut away around the one above it (the gap)
    for i in reversed(range(drives)):
        dy = i * step
        if i == 0:
            face, front = p["face"], p["front"]
        else:
            face, front = (p["lface"], p["lfront"]) if i == 1 else (p["lfront"], p["l2front"])
        body = poly(front, dy + D, w) + poly(face, dy, w)
        if i > 0:
            mid = f"cut{uid}{i}"
            above = (i - 1) * step
            defs.append(
                f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-400" y="-400" width="800" height="800">'
                '<rect x="-400" y="-400" width="800" height="800" fill="#fff"/>'
                f'{poly("#000", above, w + 2 * GAP)}{poly("#000", above + D, w + 2 * GAP)}</mask>'
            )
            body = f'<g mask="url(#{mid})">{body}</g>'
        if i == 0 and o.get("rim"):
            # light catching the top drive's front edge: a thin lighter band between top and front
            body = poly(front, dy + D, w) + poly(p["rim"], dy + 4, w) + poly(face, dy, w)
        out.append(body)
    stack = "".join(out)
    if not o.get("ledsig"):
        if p["bg"] == "none":
            # one colour: the drive light is a hole in the front, so it survives without colour
            hole = led_on_front({"ledrim": "#000", "led": "#000"})
            defs.append(f'<mask id="led{uid}" maskUnits="userSpaceOnUse" x="-400" y="-400" width="800" height="800">'
                        f'<rect x="-400" y="-400" width="800" height="800" fill="#fff"/>{hole}</mask>')
            stack = f'<g mask="url(#led{uid})">{stack}</g>'
        else:
            stack += led_on_front(p)
    stack_svg = f'<g transform="translate({SX},{SY}) scale({S})">{stack}</g>'

    aw = 26 if o.get("heavy") else 22
    if o.get("ledsig"):
        # the LED sits on the top drive's top corner and the arcs leave from it
        lx, ly = CX, CY - 22
        sig = (arc(lx, ly, 52, p["arc1"], aw) + arc(lx, ly, 96, p["arc2"], aw)
               + f'<circle cx="{lx}" cy="{ly}" r="15" fill="{p["ledrim"]}"/><circle cx="{lx}" cy="{ly}" r="10" fill="{p["led"]}"/>')
    elif o.get("arcs") == 1:
        sig = arc(CX, CY + 6, 70, p["arc1"], 28)
    else:
        sig = arc(CX, CY, 58, p["arc1"], aw) + arc(CX, CY, 104, p["arc2"], aw)
    k = 1.62 if o.get("big") else K
    body = f'<g transform="translate(256,{GY}) scale({k}) translate(-256,{-GY})">{sig}{stack_svg}</g>'
    return body, "".join(defs)


def svg(bg, body, defs, rx=116, tile=None):
    if tile:
        bgs = (f'<linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{tile[0]}"/>'
               f'<stop offset="1" stop-color="{tile[1]}"/></linearGradient>')
        defs += bgs
        rect = '<rect width="512" height="512" fill="url(#tile)"/>'
    else:
        rect = f'<rect width="512" height="512" fill="{bg}"/>' if bg != "none" else ""
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
            f'<defs><clipPath id="sq"><rect width="512" height="512" rx="{rx}"/></clipPath>{defs}</defs>'
            f'<g clip-path="url(#sq)">{rect}{body}</g></svg>')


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


def gradient_overlay(body_white, defs_white, uid):
    """Analogous tint (blue toward indigo) laid over the mark only."""
    return (
        f'<linearGradient id="gr{uid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0.25" stop-color="#7FB8FF" stop-opacity="0.35"/>'
        f'<stop offset="0.55" stop-color="#5B7CFF" stop-opacity="0"/><stop offset="1" stop-color="#5A4BE0" stop-opacity="0.45"/></linearGradient>'
        f'<mask id="gm{uid}" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">{body_white}</mask>{defs_white}',
        f'<rect width="512" height="512" fill="url(#gr{uid})" mask="url(#gm{uid})"/>',
    )


def context(path_icon, mode, out_png):
    """The icon in a home-screen row between plain stand-in icons (Rudberg: judge it in context)."""
    bg = "#101114" if mode == "dark" else "#EDEFF3"
    others = ["#E5484D", "#F5A524", "#30A46C", "#8E4EC6", "#0091FF", "#E5E7EB" if mode == "dark" else "#1F2937"]
    cells = []
    for i, c in enumerate(others[:2] + [None] + others[2:5]):
        x = 24 + i * 112
        if c is None:
            png = subprocess.run(["rsvg-convert", "-w", "176", path_icon], check=True, capture_output=True).stdout
            uri = "data:image/png;base64," + base64.b64encode(png).decode()
            cells.append(f'<image href="{uri}" x="{x}" y="24" width="88" height="88"/>')
        else:
            glyph_c = "#FFFFFF" if c not in ("#E5E7EB",) else "#111111"
            cells.append(f'<rect x="{x}" y="24" width="88" height="88" rx="20" fill="{c}"/>'
                         f'<circle cx="{x + 44}" cy="68" r="20" fill="none" stroke="{glyph_c}" stroke-width="7"/>')
    s = (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="696" height="136">'
         f'<rect width="696" height="136" fill="{bg}"/>{"".join(cells)}</svg>')
    with tempfile.NamedTemporaryFile("w", suffix=".svg", delete=False) as f:
        f.write(s)
    subprocess.run(["rsvg-convert", "-o", out_png, f.name], check=True)
    os.unlink(f.name)


TARGET_Y = 252
n = 0
for kind, o in KINDS.items():
    mb, md = glyph(PAL["mono"], o, "m")
    x, y, w, h = bbox(mb, md)
    dx, dy = 256 - (x + w / 2), TARGET_Y - (y + h / 2)
    f = 0.96 * 156 / math.hypot(w / 2, h / 2)
    for mode, p in PAL.items():
        p = dict(p)
        tile = None
        if o.get("tile") and mode != "mono":
            if mode == "light":
                tile = (R[5], R[3])
                p.update(face="#FFFFFF", front=R[8], lface=R[8], lfront=R[7], arc1="#FFFFFF", arc2=R[8], rim="#FFFFFF")
            else:
                tile = ("#14254A", "#0A1226")
        body, defs = glyph(p, o, mode)
        moved = f'<g transform="translate({dx:.1f},{dy:.1f})">{body}</g>'
        if o.get("grad") and mode != "mono":
            wb, wd = glyph({k: "#FFFFFF" for k in p}, o, mode + "w")
            gdefs, overlay = gradient_overlay(f'<g transform="translate({dx:.1f},{dy:.1f})">{wb}</g>', wd, mode)
            defs += gdefs
            moved += overlay
        name = os.path.join(OUT, f"{kind}-{mode}.svg")
        open(name, "w").write(svg(p["bg"], moved, defs, tile=tile))
        if mode != "mono":
            context(name, mode, os.path.join(OUT, f"{kind}-context-{mode}.png"))
        n += 1
    p = dict(PAL["dark"])
    body, defs = glyph(p, o, "a")
    adaptive = (f'<g transform="translate(256,256) scale({f:.3f}) translate(-256,-256)">'
                f'<g transform="translate({dx:.1f},{dy + 256 - TARGET_Y:.1f})">{body}</g></g>')
    open(os.path.join(OUT, f"{kind}-adaptive.svg"), "w").write(
        svg(p["bg"], adaptive, defs, rx=256, tile=("#14254A", "#0A1226") if o.get("tile") else None))
    n += 1
    print(f"{kind}: ink {w}x{h}, moved {dx:+.0f},{dy:+.0f}, adaptive {f:.2f}")
print(n)
