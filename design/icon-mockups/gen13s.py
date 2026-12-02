"""Mockup 13 as light/dark icon pairs, one pair per candidate app colour scheme."""
import os
import sys

OUT = sys.argv[1]
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "gen13.py")).read()
exec(src.split("v = {}")[0].replace("OUT = sys.argv[1]\nos.makedirs(OUT, exist_ok=True)\n", ""))
os.makedirs(OUT, exist_ok=True)


def icon(bg, face, under, near, far):
    return frame(bg, arc(60, near) + arc(104, far) + stack(face, under))


schemes = {
    # current mobile "Lumen" tokens: light primary #315FC4 on white, dark primary #9BBCFF on #171C22
    "s1-lumen-blue": (
        icon("#FFFFFF", "#315FC4", "#A9BEEA", "#315FC4", "#A9BEEA"),
        icon("#171C22", "#9BBCFF", "#4A6396", "#9BBCFF", "#4A6396"),
    ),
    # Lumen dark on true black (the app's AMOLED background #000000)
    "s1b-lumen-blue-black": (
        icon("#000000", "#9BBCFF", "#4A6396", "#9BBCFF", "#4A6396"),
        icon("#000000", "#9BBCFF", "#5878B4", "#9BBCFF", "#5878B4"),
    ),
    # Lumen blue with the app's violet accent #9B87F5 on the signal
    "s2-blue-violet": (
        icon("#F6F7FB", "#315FC4", "#A9BEEA", "#7C6AE0", "#C2B8F7"),
        icon("#171C22", "#EEF3F7", "#4A6396", "#9B87F5", "#5A4FA0"),
    ),
    # indigo scheme
    "s3-indigo": (
        icon("#F4F2FF", "#4B3CC4", "#B3AAF0", "#4B3CC4", "#B3AAF0"),
        icon("#14121E", "#B7A9FF", "#4E4396", "#B7A9FF", "#4E4396"),
    ),
}
LABELS = {"s1b-lumen-blue-black": ("a", "b-brighter")}
for name, (light, dark) in schemes.items():
    for mode, svg in zip(LABELS.get(name, ("light", "dark")), (light, dark)):
        with open(os.path.join(OUT, f"{name}-{mode}.svg"), "w") as f:
            f.write(svg)
print(len(schemes) * 2)
