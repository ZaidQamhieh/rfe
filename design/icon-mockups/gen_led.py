"""Chosen icon with a green status LED (the app's `online` green) mixed with other detail."""
import math
import os
import sys

OUT = sys.argv[1]
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen13.py")).read()
exec(src.split("v = {}")[0].replace("OUT = sys.argv[1]\nos.makedirs(OUT, exist_ok=True)\n", ""))
os.makedirs(OUT, exist_ok=True)

GY, K, D, LDY = 254, 1.45, 16, 18  # glyph centre, scale, slab thickness, lower-layer drop (local units)
PAL = {
    "dark": dict(bg="#000000", face="#4C8DFF", under="#2C5FCC", facet="#3D78E6", side="#1F48A3",
                 side2="#173A86", lift="#7AABFF", shade="#22499F", led="#34D399", ledrim="#0F3D2C", dim="#5D8FE8"),
    "light": dict(bg="#FFFFFF", face="#2C5FCC", under="#A9C4FF", facet="#2550B0", side="#1C3F8C",
                  side2="#7F9FE0", lift="#4A7FE6", shade="#8DA9E6", led="#16C784", ledrim="#0B4D35", dim="#8FB0F0"),
}
MASK = (
    '<mask id="onlower" maskUnits="userSpaceOnUse" x="-300" y="-300" width="600" height="600">'
    f'<polyline points="-96,{30 + LDY} 0,{80 + LDY} 96,{30 + LDY}" fill="none" stroke="#fff" stroke-width="44" '
    'stroke-linecap="round" stroke-linejoin="round"/></mask>'
)
SHADOW = "--shadow" in sys.argv
ANG = math.degrees(math.atan2(-50, 96))  # slope of the slab's right face
U = (-96 / math.hypot(96, 50), 50 / math.hypot(96, 50))  # along the right face, toward the front corner
FACE = (58, 12 + D / 2)  # middle of the right face band


def led(p, x, y, r=8):
    return f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r + 3}" fill="{p["ledrim"]}"/><circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{p["led"]}"/>'


def slab(p):
    return top(p["side"], D) + top(p["face"])


def lower(p, depth=False):
    out = []
    if depth:
        out.append(chev(p["side2"], dy=LDY + 12))
    out.append(chev(p["under"], dy=LDY))
    if SHADOW:  # the slab casts a soft shadow onto the lower layer, only where the layer is
        out.append(f'<g mask="url(#onlower)" fill="{p["shade"]}">{top(p["shade"], D + 26)}</g>')
    return "".join(out)


def build(p, kind):
    sig = arc(60, p["face"]) + arc(104, p["under"])
    extra_top = ""
    if kind == "l1-dot":
        extra_top = led(p, *FACE)
    elif kind == "l2-drive-lights":
        extra_top = "".join(
            led(p, FACE[0] + U[0] * t, FACE[1] + U[1] * t, 6.5) if i == 0 else
            f'<circle cx="{FACE[0] + U[0] * t:.1f}" cy="{FACE[1] + U[1] * t:.1f}" r="5" fill="{p["dim"]}"/>'
            for i, t in enumerate((-26, 0, 26))
        )
    elif kind == "l3-pill":
        extra_top = (
            f'<g transform="translate({FACE[0]},{FACE[1]}) rotate({ANG:.1f})">'
            f'<rect x="-24" y="-7.5" width="48" height="15" rx="7.5" fill="{p["ledrim"]}"/>'
            f'<rect x="-20" y="-4" width="40" height="8" rx="4" fill="{p["led"]}"/></g>'
        )
    elif kind == "l4-source":
        # the LED is the source of the signal: it sits where the arcs start
        sig = arc(60, p["face"]) + arc(104, p["under"]) + led_abs(p)
        extra_top = led(p, *FACE, 6)
    elif kind == "l5-lid":
        extra_top = (
            f'<g transform="translate(0,-32) scale(0.62) translate(0,32)">{top(p["lift"])}</g>'
            + led(p, 0, -32, 11)
        )
    elif kind == "l6-two-drives":
        extra_top = led(p, *FACE)
    lower_svg = lower(p, depth=(kind == "l6-two-drives"))
    if kind == "l6-two-drives":
        # a dim light on the lower drive too
        x, y = 62, 66 + LDY
        lower_svg += f'<circle cx="{x}" cy="{y}" r="9" fill="{p["ledrim"]}"/><circle cx="{x}" cy="{y}" r="6" fill="{p["dim"]}"/>'
    stack_svg = f'<g transform="translate({SX},{SY}) scale({S})">{lower_svg}{slab(p)}{extra_top}</g>'
    body = f'<g transform="translate(0,-12)"><g transform="translate(256,{GY}) scale({K}) translate(-256,{-GY})">{sig}{stack_svg}</g></g>'
    return frame(p["bg"], body, defs=MASK)


def led_abs(p):
    return f'<circle cx="{CX}" cy="{CY}" r="14" fill="{p["ledrim"]}"/><circle cx="{CX}" cy="{CY}" r="10" fill="{p["led"]}"/>'


KINDS = ["l1-dot", "l2-drive-lights", "l3-pill", "l4-source", "l5-lid", "l6-two-drives"]
for kind in KINDS:
    for mode, p in PAL.items():
        with open(os.path.join(OUT, f"{kind}-{mode}.svg"), "w") as f:
            f.write(build(p, kind))
print(len(KINDS) * 2)
