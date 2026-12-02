"""Mockup 13 in different blues: dark icon on black, light icon on white."""
import os
import sys

OUT = sys.argv[1]
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen13.py")).read()
exec(src.split("v = {}")[0].replace("OUT = sys.argv[1]\nos.makedirs(OUT, exist_ok=True)\n", ""))
os.makedirs(OUT, exist_ok=True)


GY = 254  # vertical centre of the glyph (arcs top 118, stack bottom 390)


def icon(bg, face, under, k=1.0):
    glyph = arc(60, face) + arc(104, under) + stack(face, under)
    return frame(bg, f'<g transform="translate(256,{GY}) scale({k}) translate(-256,{-GY})">{glyph}</g>')


# name: (dark face, dark under) on black, (light face, light under) on white
BLUES = {
    "b1-seed": (("#4C8DFF", "#2C5FCC"), ("#2C5FCC", "#A9C4FF")),  # the app's own seed/seedDim tokens
    "b2-azure": (("#3B9BFF", "#1D5BB0"), ("#0A6AE0", "#A6D0FF")),
    "b3-system": (("#0A84FF", "#0050A8"), ("#007AFF", "#9CCBFF")),
    "b4-cobalt": (("#4D74FF", "#2A40B8"), ("#2F55E8", "#B3C2FF")),
    "b5-sky": (("#38BDF8", "#0E6E99"), ("#0284C7", "#A5DDF7")),
    "b6-ice": (("#A5D8FF", "#4A86B8"), ("#3A7BB8", "#C4E2FA")),
    "b7-ultramarine": (("#5B6CFF", "#2F38B0"), ("#3D4BE0", "#BDC3FF")),
    "b8-steel": (("#7AA7D9", "#3D5F86"), ("#3F6896", "#BCD0E6")),
}
for name, (dark, light) in BLUES.items():
    for mode, bg, (face, under) in (("dark", "#000000", dark), ("light", "#FFFFFF", light)):
        with open(os.path.join(OUT, f"{name}-{mode}.svg"), "w") as f:
            f.write(icon(bg, face, under))
# bigger glyph: every blue at 1.3x, and the seed blue at four sizes to compare
big = os.path.join(OUT, "..", OUT.rstrip("/") + "-big")
os.makedirs(big, exist_ok=True)
for name, (dark, light) in BLUES.items():
    for mode, bg, (face, under) in (("dark", "#000000", dark), ("light", "#FFFFFF", light)):
        with open(os.path.join(big, f"{name}-{mode}-x1.3.svg"), "w") as f:
            f.write(icon(bg, face, under, 1.3))
sizes = os.path.join(OUT, "..", OUT.rstrip("/") + "-sizes")
os.makedirs(sizes, exist_ok=True)
(df, du), (lf, lu) = BLUES["b1-seed"]
for k in (1.0, 1.15, 1.3, 1.45):
    with open(os.path.join(sizes, f"b1-x{k:.2f}-dark.svg"), "w") as f:
        f.write(icon("#000000", df, du, k))
    with open(os.path.join(sizes, f"b1-x{k:.2f}-light.svg"), "w") as f:
        f.write(icon("#FFFFFF", lf, lu, k))
print(len(BLUES) * 2)
