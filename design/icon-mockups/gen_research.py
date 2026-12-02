"""Chosen icon rebuilt from RESEARCH.md: one depth effect each, the LED as a shape, small-size and one-colour tests.

Writes research/<kind>-{dark,light,mono,adaptive}.svg. Every mark is centred on its measured bounding box.
"""
import math
import os
import subprocess
import sys
import tempfile

OUT = sys.argv[1]
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen13.py")).read()
exec(src.split("v = {}")[0].replace("OUT = sys.argv[1]\nos.makedirs(OUT, exist_ok=True)\n", ""))
os.makedirs(OUT, exist_ok=True)

GY, K = 254, 1.45
PAL = {
    "dark": dict(bg="#000000", face="#4C8DFF", under="#2C5FCC", side="#1F48A3", lift="#8DB6FF",
                 shade="#22499F", led="#34D399", ledrim="#0F3D2C"),
    "light": dict(bg="#FFFFFF", face="#2C5FCC", under="#A9C4FF", side="#1C3F8C", lift="#5C8DF0",
                  shade="#8DA9E6", led="#16C784", ledrim="#0B4D35"),
    # one-colour version (Android themed icon, print, the squint test): every part the same ink
    "mono": dict(bg="none", face="#111111", under="#111111", side="#111111", lift="#111111",
                 shade="#111111", led="#111111", ledrim="#111111"),
}

# each variant names its one depth device and its LED style
KINDS = {
    "r1-stripped": dict(),                                  # flat, nothing but layers, arcs and the source LED
    "r2-shadow": dict(shadow=True),                         # depth: soft shadow on the lower layer only
    "r3-top-light": dict(toplight=True),                    # depth: Material top-edge light only
    "r4-slab-edge": dict(slab=True),                        # depth: slab thickness only (for comparison)
    "r5-bold": dict(shadow=True, bold=True),                # heavier strokes and wider gaps for 24 px
    "r6-corner-signal": dict(corner=True, bezel=True),      # signal leaves the drive's corner: not a wifi mark
    "r7-bezel": dict(bezel=True),                           # LED cut into the drive: survives one colour
    "r8-best": dict(bezel=True, shadow=True, bold=True),    # bezel LED + shadow + bold
}


def top_w(fill, dy, w):
    return (
        f'<polygon points="{TOP}" transform="translate(0,{dy})" fill="{fill}" stroke="{fill}" '
        f'stroke-width="{w}" stroke-linejoin="round"/>'
    )


def arc_at(cx, cy, r, color, w, deg=48, rot=0):
    a0, a1 = math.radians(rot - deg), math.radians(rot + deg)
    x0, y0 = cx + r * math.sin(a0), cy - r * math.cos(a0)
    x1, y1 = cx + r * math.sin(a1), cy - r * math.cos(a1)
    return (
        f'<path d="M{x0:.1f},{y0:.1f} A{r},{r} 0 0 1 {x1:.1f},{y1:.1f}" fill="none" stroke="{color}" '
        f'stroke-width="{w}" stroke-linecap="round"/>'
    )


def glyph(p, o):
    bold = o.get("bold")
    tw, cw, ldy = (46, 50, 26) if bold else (40, 44, 18)  # top stroke, chevron stroke, lower-layer drop
    aw = 25 if bold else 20
    slab_d = 16 if o.get("slab") else 0
    led_xy = (0, -34)  # bezel LED: middle of the top face (local units)
    defs = []

    # lower layer, with the cast shadow confined to it
    lower = chev(p["under"], dy=ldy, w=cw)
    if o.get("shadow") and p["bg"] != "none":
        defs.append(
            '<mask id="onlower" maskUnits="userSpaceOnUse" x="-300" y="-300" width="600" height="600">'
            f'<polyline points="-96,{30 + ldy} 0,{80 + ldy} 96,{30 + ldy}" fill="none" stroke="#fff" '
            f'stroke-width="{cw}" stroke-linecap="round" stroke-linejoin="round"/></mask>'
        )
        lower += f'<g mask="url(#onlower)">{top_w(p["shade"], slab_d + ldy + 16, tw)}</g>'

    # upper layer
    upper = ""
    if slab_d:
        upper += top_w(p["side"], slab_d, tw)
    if o.get("toplight"):
        upper += top_w(p["lift"], -6, tw)
    face_mask = ""
    if o.get("bezel"):
        # a real hole in the drive (so it reads in one colour), with the green LED inside it
        x, y = led_xy
        defs.append(
            '<mask id="bezel" maskUnits="userSpaceOnUse" x="-300" y="-300" width="600" height="600">'
            '<rect x="-300" y="-300" width="600" height="600" fill="#fff"/>'
            f'<circle cx="{x}" cy="{y}" r="{21 if bold else 19}" fill="#000"/></mask>'
        )
        face_mask = ' mask="url(#bezel)"'
    upper += f'<g{face_mask}>{top_w(p["face"], 0, tw)}</g>'
    if o.get("bezel"):
        upper += f'<circle cx="{led_xy[0]}" cy="{led_xy[1]}" r="{12 if bold else 11}" fill="{p["led"]}"/>'

    stack_svg = f'<g transform="translate({SX},{SY}) scale({S})">{lower}{upper}'

    # signal
    if o.get("corner"):
        # arcs centred on the bezel LED, turned toward the upper right
        x, y = led_xy
        sig_local = "".join(arc_at(x, y, r, c, aw / S, deg=30, rot=40) for r, c in ((108, p["face"]), (170, p["under"])))
        stack_svg += sig_local + "</g>"
        sig = ""
    else:
        stack_svg += "</g>"
        r0, r1 = (58, 106) if bold else (60, 104)
        sig = arc_at(CX, CY, r0, p["face"], aw) + arc_at(CX, CY, r1, p["under"], aw)
        if not o.get("bezel"):
            # the source LED: a separate shape, so it survives one colour
            sig += f'<circle cx="{CX}" cy="{CY}" r="13" fill="{p["ledrim"]}"/><circle cx="{CX}" cy="{CY}" r="10" fill="{p["led"]}"/>'
    if sig and not o.get("bezel"):
        sig = f'<g transform="translate(0,-10)">{sig}</g>'  # clear gap between the source LED and the drive
    body = f'<g transform="translate(256,{GY}) scale({K}) translate(-256,{-GY})">{sig}{stack_svg}</g>'
    return body, "".join(defs)


def svg(bg, body, defs, clip_rx=116):
    rect = f'<rect width="512" height="512" fill="{bg}"/>' if bg != "none" else ""
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
        f'<defs><clipPath id="sq"><rect width="512" height="512" rx="{clip_rx}"/></clipPath>{defs}</defs>'
        f'<g clip-path="url(#sq)">{rect}{body}</g></svg>'
    )


def bbox(body, defs):
    """Bounding box of the ink, measured from a one-colour render."""
    with tempfile.TemporaryDirectory() as d:
        s, png = os.path.join(d, "g.svg"), os.path.join(d, "g.png")
        open(s, "w").write(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-256 -256 1024 1024" width="1024" height="1024">'
            f"<defs>{defs}</defs>{body}</svg>"
        )
        subprocess.run(["rsvg-convert", "-o", png, s], check=True)
        g = subprocess.run(["magick", png, "-alpha", "extract", "-format", "%@", "info:"],
                           check=True, capture_output=True, text=True).stdout
    wh, x, y = g.split("+")
    w, h = map(int, wh.split("x"))
    return int(x) - 256, int(y) - 256, w, h


TARGET_Y = 252  # a touch above the middle, where the eye puts the centre
n = 0
for kind, o in KINDS.items():
    mono_body, mono_defs = glyph(PAL["mono"], o)
    x, y, w, h = bbox(mono_body, mono_defs)
    dx, dy = 256 - (x + w / 2), TARGET_Y - (y + h / 2)
    # Android adaptive: the whole mark inside the 66/108 safe circle (radius 156 px of 512)
    f = 0.96 * 156 / math.hypot(w / 2, h / 2)
    for mode, p in PAL.items():
        body, defs = glyph(p, o)
        moved = f'<g transform="translate({dx:.1f},{dy:.1f})">{body}</g>'
        open(os.path.join(OUT, f"{kind}-{mode}.svg"), "w").write(svg(p["bg"], moved, defs))
        n += 1
    p = PAL["dark"]
    body, defs = glyph(p, o)
    adaptive = (
        f'<g transform="translate(256,256) scale({f:.3f}) translate(-256,-256)">'
        f'<g transform="translate({dx:.1f},{dy + 256 - TARGET_Y:.1f})">{body}</g></g>'
    )
    open(os.path.join(OUT, f"{kind}-adaptive.svg"), "w").write(svg(p["bg"], adaptive, defs, clip_rx=256))
    n += 1
    print(f"{kind}: ink {w}x{h}, moved {dx:+.0f},{dy:+.0f}, adaptive scale {f:.2f}")
print(n)
