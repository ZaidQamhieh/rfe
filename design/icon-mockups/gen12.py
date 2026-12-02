"""Ten variants of mockup 12 (two linked layers: phone and PC), each in its own palette."""
import os
import sys

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

TOP = "0,-82 96,-32 0,18 -96,-32"


def frame(bg, body, defs=""):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
        f'<defs><clipPath id="sq"><rect width="512" height="512" rx="116"/></clipPath>{defs}</defs>'
        f'<g clip-path="url(#sq)"><rect width="512" height="512" fill="{bg}"/>{body}</g></svg>'
    )


def poly(fill, dy=0, extra=""):
    return (
        f'<polygon points="{TOP}" transform="translate(0,{dy})" fill="{fill}" stroke="{fill}" '
        f'stroke-width="40" stroke-linejoin="round" {extra}/>'
    )


def tile(x, y, s, face, side=None, extra=""):
    """A layer tile; `side` gives it a visible thickness edge."""
    edge = poly(side, 24) if side else ""
    return f'<g transform="translate({x},{y}) scale({s})">{edge}{poly(face, 0, extra)}</g>'


def outline(x, y, s, color, w=22):
    return (
        f'<g transform="translate({x},{y}) scale({s})"><polygon points="0,-102 116,-42 0,20 -116,-42" '
        f'fill="none" stroke="{color}" stroke-width="{w}" stroke-linejoin="round"/></g>'
    )


def bez(p0, p1, p2, p3, t):
    u = 1 - t
    return tuple(u**3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t**3 * d for a, b, c, d in zip(p0, p1, p2, p3))


def dots(p0, p1, p2, p3, color, n=6, r0=6, r1=6, t0=0.22, t1=0.78):
    out = []
    for i in range(n):
        t = t0 + (t1 - t0) * i / (n - 1)
        x, y = bez(p0, p1, p2, p3, t)
        r = r0 + (r1 - r0) * i / (n - 1)
        out.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r:.1f}" fill="{color}"/>')
    return "".join(out)


def link(ph, sp, pc, sc, color, n=5, r0=6, r1=6, off=0):
    """Dotted trail from the phone tile's upper-right edge to the PC tile's lower-left edge."""
    x0, y0 = ph[0] + 64 * sp, ph[1] - 74 * sp
    x3, y3 = pc[0] - 66 * sc, pc[1] + 17 * sc
    dx, dy = x3 - x0, y3 - y0
    ln = (dx * dx + dy * dy) ** 0.5
    nx, ny = -dy / ln, dx / ln
    x0, y0, x3, y3 = x0 + nx * off, y0 + ny * off, x3 + nx * off, y3 + ny * off
    if (ph, pc) == (PH, PC):
        p = [(a + nx * off, b + ny * off) for a, b in ((196, 300), (196, 246), (316, 266), (316, 212))]
        return dots(*p, color, n, r0, r1, 0.3, 0.78)
    bow = 10
    p1 = (x0 + dx / 3 - nx * bow, y0 + dy / 3 - ny * bow)
    p2 = (x0 + 2 * dx / 3 - nx * bow, y0 + 2 * dy / 3 - ny * bow)
    return dots((x0, y0), p1, p2, (x3, y3), color, n, r0, r1, 0.0, 1.0)


def keyhole_mask(mid, x, y, s):
    return (
        f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-600" y="-600" width="1200" height="1200">'
        '<rect x="-600" y="-600" width="1200" height="1200" fill="#fff"/>'
        f'<g transform="translate({x},{y}) scale({s})" fill="#000"><circle r="17"/>'
        '<polygon points="-8,4 8,4 13,42 -13,42" stroke="#000" stroke-width="8" stroke-linejoin="round"/></g></mask>'
    )


# shared diagonal layout: phone bottom-left, PC top-right, S-curve between their centres
PH, PC = (172, 320), (340, 206)

v = {}

# 1 emerald: thickness on both tiles, dots grow toward the PC (a transfer under way)
v["12a-emerald"] = frame(
    "#0F7B63",
    link(PH, 0.74, PC, 0.74, "#CFF5E8", r0=5, r1=9)
    + tile(*PH, 0.74, "#9FE6CF", "#0A5A48")
    + tile(*PC, 0.74, "#FFFFFF", "#0A5A48"),
)

# 2 coral: phone small, PC large, so the two devices read by size
v["12b-coral"] = frame(
    "#EF5A42",
    link((162, 350), 0.56, (332, 206), 0.86, "#FFFFFF", r0=6, r1=6)
    + tile(162, 350, 0.56, "#FFD3C7", "#C9402B")
    + tile(332, 206, 0.86, "#FFFFFF", "#C9402B"),
)

# 3 graphite and lime: straight dashed link with end nodes
v["12c-graphite-lime"] = frame(
    "#17191D",
    link(PH, 0.74, PC, 0.74, "#D4F25A", n=5, r0=6, r1=6)
    + tile(*PH, 0.74, "#5B6270", "#2B2F36")
    + tile(*PC, 0.74, "#D4F25A", "#7E9324"),
)

# 4 plum and amber
v["12d-plum-amber"] = frame(
    "#2E1240",
    link(PH, 0.74, PC, 0.74, "#FFB547", r0=5, r1=9)
    + tile(*PH, 0.74, "#D7A6F5", "#7B4C9E")
    + tile(*PC, 0.74, "#FFB547", "#B9761A"),
)

# 5 cream and ink, light icon
v["12e-cream-ink"] = frame(
    "#F5EFE3",
    link(PH, 0.74, PC, 0.74, "#1F2A3A")
    + tile(*PH, 0.74, "#E0773F", "#B45526")
    + tile(*PC, 0.74, "#1F2A3A", "#0E141D"),
)

# 6 forest and mint: the PC tile carries a keyhole (paired, trusted)
v["12f-forest-key"] = frame(
    "#0F3A2D",
    link(PH, 0.74, PC, 0.74, "#4FD1A1")
    + tile(*PH, 0.74, "#4FD1A1", "#0B2A21")
    + tile(*PC, 0.74, "#EAF7EF", "#0B2A21", 'mask="url(#kh)"'),
    defs=keyhole_mask("kh", 0, -50, 1.2),
)

# 7 ocean and yellow: side by side, link arcs over the top
v["12g-ocean-arc"] = frame(
    "#0B4A63",
    dots((150, 286), (170, 150), (342, 150), (362, 286), "#F6C85F", n=7, r0=7, r1=7, t0=0.18, t1=0.82)
    + tile(150, 318, 0.62, "#7FD3E8", "#073445")
    + tile(362, 318, 0.62, "#FFFFFF", "#073445"),
)

# 8 crimson: two parallel dotted paths, sync both ways
v["12h-crimson-sync"] = frame(
    "#A8102F",
    link(PH, 0.74, PC, 0.74, "#FF9FB4", r0=5, r1=5, off=-14)
    + link(PH, 0.74, PC, 0.74, "#FFFFFF", r0=5, r1=5, off=14)
    + tile(*PH, 0.74, "#FF9FB4", "#7A0B22")
    + tile(*PC, 0.74, "#FFFFFF", "#7A0B22"),
)

# 9 orange and espresso, the phone tile is an outline (the remote side)
v["12i-orange-outline"] = frame(
    "#FF7417",
    link(PH, 0.74, PC, 0.74, "#2A160A")
    + outline(PH[0], PH[1] + 4, 0.68, "#2A160A", w=24)
    + tile(*PC, 0.74, "#2A160A", "#B34F0C"),
)

# 10 black with one red accent
v["12j-mono-red"] = frame(
    "#0B0B0C",
    link(PH, 0.74, PC, 0.74, "#FF4D2E", r0=5, r1=9)
    + tile(*PH, 0.74, "#3A3A40", "#1E1E22")
    + tile(*PC, 0.74, "#FFFFFF", "#3A3A40"),
)

for name, svg in v.items():
    with open(os.path.join(OUT, f"{name}.svg"), "w") as f:
        f.write(svg)
print(len(v))
