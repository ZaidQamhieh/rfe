"""The chosen icon (mockup 13, seed blue, 1.45x) with more detail, several approaches, dark and light."""
import os
import sys

OUT = sys.argv[1]
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen13.py")).read()
exec(src.split("v = {}")[0].replace("OUT = sys.argv[1]\nos.makedirs(OUT, exist_ok=True)\n", ""))
os.makedirs(OUT, exist_ok=True)

GY, K = 254, 1.45
PAL = {
    # bg, face, under, facet (shaded half), side (thickness), lift (lighter inset / highlight)
    "dark": dict(bg="#000000", face="#4C8DFF", under="#2C5FCC", facet="#3D78E6", side="#1F48A3", lift="#7AABFF"),
    "light": dict(bg="#FFFFFF", face="#2C5FCC", under="#A9C4FF", facet="#2550B0", side="#1C3F8C", lift="#4A7FE6"),
}
CLIP = '<clipPath id="right" clipPathUnits="userSpaceOnUse"><rect x="0" y="-300" width="400" height="600"/></clipPath>'


def glyph(p, depth=False, facets=False, inset=False, led=False, arcs2=False):
    parts = [chev(p["under"])]
    if facets:  # the lower layer is lit from the left too
        parts.append(f'<g clip-path="url(#right)">{chev(p["side"] if depth else p["facet"])}</g>')
    if depth:
        parts.append(top(p["side"], 14))
    parts.append(top(p["face"]))
    if facets:
        parts.append(f'<g clip-path="url(#right)">{top(p["facet"])}</g>')
    if inset:
        parts.append(f'<g transform="translate(0,-32) scale(0.62) translate(0,32)">{top(p["lift"])}</g>')
        if facets:
            parts.append(
                f'<g transform="translate(0,-32) scale(0.62) translate(0,32)"><g clip-path="url(#right)">{top(p["face"])}</g></g>'
            )
    if led:
        parts.append(f'<circle cx="62" cy="14" r="5.5" fill="{p["lift"]}"/>')
    stack_svg = f'<g transform="translate({SX},{SY}) scale({S})">{"".join(parts)}</g>'
    if arcs2:  # each arc in two tones, echoing the lit and shaded halves
        sig = (
            f'<clipPath id="half" clipPathUnits="userSpaceOnUse"><rect x="{CX}" y="0" width="300" height="512"/></clipPath>'
            + arc(60, p["face"]) + arc(104, p["under"])
            + f'<g clip-path="url(#half)">{arc(60, p["facet"])}{arc(104, p["side"] if p["bg"] == "#000000" else p["under"])}</g>'
        )
    else:
        sig = arc(60, p["face"]) + arc(104, p["under"])
    body = sig + stack_svg
    return frame(p["bg"], f'<g transform="translate(256,{GY}) scale({K}) translate(-256,{-GY})">{body}</g>', defs=CLIP)


VARIANTS = {
    "d0-current": {},
    "d1-depth": dict(depth=True),
    "d2-facets": dict(facets=True),
    "d3-inset": dict(inset=True),
    "d4-depth-facets": dict(depth=True, facets=True),
    "d5-depth-led": dict(depth=True, led=True),
    "d6-full": dict(depth=True, facets=True, inset=True, arcs2=True),
}
for name, opts in VARIANTS.items():
    for mode, p in PAL.items():
        with open(os.path.join(OUT, f"{name}-{mode}.svg"), "w") as f:
            f.write(glyph(p, **opts))
print(len(VARIANTS) * 2)
