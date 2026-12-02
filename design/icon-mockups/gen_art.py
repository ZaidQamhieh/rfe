"""Ten new marks in f01's art direction: one thick, round-ended white line drawing on the seed-blue
gradient, one green dot, nothing else. Different subjects, not variants of the r.

Reuses gen_rdot.py's helpers and output loop. Writes art/<kind>-{circle,squircle,mono}.svg and art/lineup.png.
"""
import os

src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen_rdot.py")).read()
exec(src.split("# the r of f01")[0])

M = {}


def polar(cx, cy, r, deg):
    """Point at `deg` degrees clockwise from straight up."""
    a = math.radians(deg)
    return round(cx + r * math.sin(a), 1), round(cy - r * math.cos(a), 1)


def arc_deg(cx, cy, r, deg0, deg1, w, color=W):
    (x0, y0), (x1, y1) = polar(cx, cy, r, deg0), polar(cx, cy, r, deg1)
    large = 1 if deg1 - deg0 > 180 else 0
    return (f'<path d="M{x0},{y0} A{r},{r} 0 {large} 1 {x1},{y1}" fill="none" stroke="{color}" '
            f'stroke-width="{w}" stroke-linecap="round"/>')


def arc_r(cx, cy, r, w=34):
    """An arc opening to the right of (cx, cy)."""
    return arc_deg(cx, cy, r, 50, 130, w)

# 1 a route: from a ring (here) along a curve to the green dot (there)
M["a01-route"] = (
    '<circle cx="176" cy="366" r="34" fill="none" stroke="#FFFFFF" stroke-width="36"/>'
    + stroke("M176,314 V300 C176,232 336,272 336,204", 44) + dot(336, 136, 36), "", BLUE, "route to the dot")

# 2 a key, the green dot in its bow
M["a02-key"] = (
    '<circle cx="196" cy="196" r="66" fill="none" stroke="#FFFFFF" stroke-width="48"/>'
    + stroke("M246,246 L364,364 M330,330 L362,298 M296,296 L318,274", 48) + dot(196, 196, 24), "", BLUE, "key")

# 3 two chain links, the green dot in the upper one
_link = '<rect x="-96" y="-42" width="192" height="84" rx="42" fill="none" stroke="#FFFFFF" stroke-width="40"/>'
M["a03-link"] = (
    f'<g transform="translate(196,316) rotate(-45)">{_link}</g><g transform="translate(316,196) rotate(-45)">{_link}</g>'
    + dot(354, 158, 16), "", BLUE, "chain link")

# 4 an open ring with the green dot in the gap: a status light on its orbit
M["a04-orbit"] = (arc_deg(256, 256, 110, 92, 358, 52) + dot(*polar(256, 256, 110, 45), 34), "", BLUE,
                  "open ring, dot in the gap")

# 5 a house, the green dot as its door: your own computer at home
M["a05-home"] = (stroke("M180,240 V368 H332 V240 M144,266 L256,166 L368,266", 48) + dot(256, 300, 28), "", BLUE,
                 "home")

# 6 a prompt: a chevron and the green dot, as if typing on the other machine
M["a06-prompt"] = (stroke("M170,180 L262,256 L170,332", 56) + dot(326, 318, 34), "", BLUE, "prompt")

# 7 a phone outline sending a signal from a green dot
M["a07-phone"] = (
    '<rect x="128" y="146" width="128" height="228" rx="34" fill="none" stroke="#FFFFFF" stroke-width="42"/>'
    + dot(308, 190, 22) + arc_r(308, 190, 56) + arc_r(308, 190, 102), "", BLUE, "phone with a signal")

# 8 two screens linked by a line, the green dot on the link
M["a08-two-screens"] = (
    '<rect x="128" y="262" width="104" height="120" rx="26" fill="none" stroke="#FFFFFF" stroke-width="38"/>'
    '<rect x="264" y="130" width="124" height="104" rx="26" fill="none" stroke="#FFFFFF" stroke-width="38"/>'
    + stroke("M232,300 C268,300 270,234 300,234", 30) + dot(258, 268, 22), "", BLUE, "two screens linked")

# 9 a compass: ring and needle, the needle's tip green (explorer)
M["a09-compass"] = (
    '<circle cx="256" cy="256" r="118" fill="none" stroke="#FFFFFF" stroke-width="40"/>'
    + stroke("M256,256 L206,306", 40) + stroke("M256,256 L306,206", 40, GREEN), "", BLUE, "compass")

# 10 a page with a folded corner, the green dot on it
M["a10-page"] = (stroke("M180,140 H282 L340,198 V372 H180 Z M282,144 V198 H336", 44) + dot(260, 300, 30), "", BLUE,
                 "page")

exec("def frame(" + src.split("def frame(")[1])
