"""Ten variants of mockup 13 (layer stack with a signal above it), each in its own palette."""
import math
import os
import sys

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

TOP = "0,-82 96,-32 0,18 -96,-32"
SX, SY, S = 256, 310, 0.78  # stack centre and scale
CX, CY = 256, 222  # signal centre, just above the stack's top corner


def frame(bg, body, defs=""):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
        f'<defs><clipPath id="sq"><rect width="512" height="512" rx="116"/></clipPath>{defs}</defs>'
        f'<g clip-path="url(#sq)"><rect width="512" height="512" fill="{bg}"/>{body}</g></svg>'
    )


def top(fill, dy=0, extra=""):
    return (
        f'<polygon points="{TOP}" transform="translate(0,{dy})" fill="{fill}" stroke="{fill}" '
        f'stroke-width="40" stroke-linejoin="round" {extra}/>'
    )


def chev(fill, dy=0, w=44):
    return (
        f'<polyline points="-96,{30+dy} 0,{80+dy} 96,{30+dy}" fill="none" stroke="{fill}" '
        f'stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"/>'
    )


def stack(face, under, side=None, extra="", third=None, y=SY, s=S):
    edge = top(side, 22) if side else ""
    more = chev(third, 54) if third else ""
    return f'<g transform="translate({SX},{y}) scale({s})">{more}{chev(under)}{edge}{top(face, 0, extra)}</g>'


def arc(r, color, w=20, deg=48, dash=None, cy=CY):
    a = math.radians(deg)
    x0, y0 = CX - r * math.sin(a), cy - r * math.cos(a)
    x1 = CX + r * math.sin(a)
    d = f' stroke-dasharray="{dash}"' if dash else ""
    return (
        f'<path d="M{x0:.1f},{y0:.1f} A{r},{r} 0 0 1 {x1:.1f},{y0:.1f}" fill="none" stroke="{color}" '
        f'stroke-width="{w}" stroke-linecap="round"{d}/>'
    )


def outline_stack(color, w=22):
    return (
        f'<g transform="translate({SX},{SY}) scale({S})" fill="none" stroke="{color}" stroke-width="{w / S:.1f}" '
        'stroke-linejoin="round" stroke-linecap="round">'
        '<polygon points="0,-102 116,-42 0,20 -116,-42"/><polyline points="-116,30 0,90 116,30"/></g>'
    )


def keyhole_mask(mid, x, y, s):
    return (
        f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-600" y="-600" width="1200" height="1200">'
        '<rect x="-600" y="-600" width="1200" height="1200" fill="#fff"/>'
        f'<g transform="translate({x},{y}) scale({s})" fill="#000"><circle r="17"/>'
        '<polygon points="-8,4 8,4 13,42 -13,42" stroke="#000" stroke-width="8" stroke-linejoin="round"/></g></mask>'
    )


v = {}

# 1 emerald: concentric arcs on one centre, the signal fades outward
v["13a-emerald"] = frame(
    "#0F7B63",
    arc(60, "#CFF5E8") + arc(104, "#7FD8BC") + stack("#FFFFFF", "#7FD8BC"),
)

# 2 coral: layers with a solid edge, so the stack has depth
v["13b-coral"] = frame(
    "#EF5A42",
    arc(60, "#FFFFFF") + arc(104, "#FFC2B5") + stack("#FFFFFF", "#FFC2B5", side="#C9402B"),
)

# 3 graphite and lime: a source dot under the arcs, like a wifi mark
v["13c-graphite-lime"] = frame(
    "#17191D",
    f'<circle cx="{CX}" cy="{CY}" r="13" fill="#D4F25A"/>'
    + arc(54, "#D4F25A", w=18) + arc(96, "#8FA63A", w=18)
    + stack("#D4F25A", "#5B6270", y=SY + 18),
)

# 4 plum and amber: three arcs, thinner
v["13d-plum-amber"] = frame(
    "#2E1240",
    arc(48, "#FFB547", w=16) + arc(82, "#E59A3A", w=16) + arc(116, "#B7782A", w=16)
    + stack("#FFB547", "#B98AE0"),
)

# 5 cream and ink, light icon
v["13e-cream-ink"] = frame(
    "#F5EFE3",
    arc(60, "#1F2A3A") + arc(104, "#E0773F") + stack("#1F2A3A", "#E0773F"),
)

# 6 forest and mint: keyhole in the top layer (remote, but locked to you)
v["13f-forest-key"] = frame(
    "#0F3A2D",
    arc(60, "#4FD1A1") + arc(104, "#2E8F6C")
    + stack("#EAF7EF", "#4FD1A1", extra='mask="url(#kh)"'),
    defs=keyhole_mask("kh", 0, -50, 1.15),
)

# 7 ocean and yellow: dotted arcs, matching the dotted link of 12
v["13g-ocean-dotted"] = frame(
    "#0B4A63",
    arc(60, "#F6C85F", w=16, dash="0.1 24") + arc(104, "#F6C85F", w=16, dash="0.1 26")
    + stack("#FFFFFF", "#7FD3E8"),
)

# 8 crimson: three layers (more drives), wider arcs
v["13h-crimson-three"] = frame(
    "#A8102F",
    arc(56, "#FFFFFF", w=18, deg=55, cy=CY - 14) + arc(98, "#FF9FB4", w=18, deg=55, cy=CY - 14)
    + stack("#FFFFFF", "#FF9FB4", third="#E0577A", y=SY - 18, s=0.72),
)

# 9 orange and espresso: monoline, works as the Android themed icon
v["13i-orange-line"] = frame(
    "#FF7417",
    arc(56, "#2A160A", w=20) + arc(100, "#2A160A", w=20) + outline_stack("#2A160A"),
)

# 10 black with one red accent: only the signal is coloured
v["13j-mono-red"] = frame(
    "#0B0B0C",
    arc(60, "#FF4D2E") + arc(104, "#FF4D2E") + stack("#FFFFFF", "#4A4A52"),
)

for name, svg in v.items():
    with open(os.path.join(OUT, f"{name}.svg"), "w") as f:
        f.write(svg)
print(len(v))
