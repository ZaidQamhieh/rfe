"""Generate 30 RFE app-icon mockups as standalone SVGs (512x512)."""
import os
import sys

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

BLUE = "#2B6CF6"
NAVY = "#151A52"
DEEP = "#0F1338"
INDIGO = "#3A40C4"
PERI = "#A9B0FF"
PERI2 = "#6670F5"
WHITE = "#FFFFFF"

TOP = "0,-82 96,-32 0,18 -96,-32"


def frame(bg, body, defs="", deco=""):
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">'
        f'<defs><clipPath id="sq"><rect width="512" height="512" rx="116"/></clipPath>{defs}</defs>'
        f'<g clip-path="url(#sq)"><rect width="512" height="512" fill="{bg}"/>{deco}{body}</g></svg>'
    )


def top(fill, extra=""):
    return f'<polygon points="{TOP}" fill="{fill}" stroke="{fill}" stroke-width="40" stroke-linejoin="round" {extra}/>'


def chev(fill, dy=0, w=44):
    return (
        f'<polyline points="-96,{30+dy} 0,{80+dy} 96,{30+dy}" fill="none" stroke="{fill}" '
        f'stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"/>'
    )


def stack(t, b, x=256, y=256, s=1.0, top_extra=""):
    return f'<g transform="translate({x},{y}) scale({s})">{top(t, top_extra)}{chev(b)}</g>'


def keyhole(fill, x=0, y=0, s=1.0):
    return (
        f'<g transform="translate({x},{y}) scale({s})" fill="{fill}">'
        '<circle r="17"/>'
        f'<polygon points="-8,4 8,4 13,42 -13,42" stroke="{fill}" stroke-width="8" stroke-linejoin="round"/></g>'
    )


def ring(cx, cy, R, r):
    return (
        f"M{cx-R},{cy} a{R},{R} 0 1,0 {2*R},0 a{R},{R} 0 1,0 {-2*R},0 Z "
        f"M{cx-r},{cy} a{r},{r} 0 1,0 {2*r},0 a{r},{r} 0 1,0 {-2*r},0 Z"
    )


def key(fill, transform, R=50, r=20, length=190):
    """Horizontal key, bow centred at the origin, bit hanging below the far end."""
    return (
        f'<g transform="{transform}" fill="{fill}">'
        f'<path fill-rule="evenodd" d="{ring(0, 0, R, r)}"/>'
        f'<rect x="{R-8}" y="-13" width="{length-R+8}" height="26" rx="13"/>'
        f'<rect x="{length-34}" y="-4" width="34" height="46" rx="9"/>'
        f'<rect x="{length-78}" y="-4" width="30" height="34" rx="9"/></g>'
    )


def mask_keyhole(mid, x, y, s):
    return (
        f'<mask id="{mid}" maskUnits="userSpaceOnUse" x="-600" y="-600" width="1200" height="1200">'
        '<rect x="-600" y="-600" width="1200" height="1200" fill="#fff"/>'
        f'{keyhole("#000", x, y, s)}</mask>'
    )


def circ(cx, cy, r, fill):
    return f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}"/>'


icons = {}

# 01 the reference, cleaned up
icons["01-stack"] = frame(BLUE, stack(WHITE, PERI))

# 02 the dark reference, cleaned up
icons["02-stack-night"] = frame(
    NAVY, stack(WHITE, PERI2), deco=circ(500, 10, 180, "#262B8F") + circ(0, 520, 210, INDIGO)
)

# 03 three drives
icons["03-three-layers"] = frame(
    "#2259E0",
    '<g transform="translate(256,234) scale(0.86)">'
    + top(WHITE) + chev("#C7CCFF") + chev("#7F8AFF", dy=56) + "</g>",
)

# 04 keyhole cut out of the top layer
icons["04-keyhole-layer"] = frame(
    BLUE,
    stack(WHITE, PERI, top_extra='mask="url(#kh)"'),
    defs=mask_keyhole("kh", 0, -52, 1.15),
)

# 05 the top layer is the bow of a key
icons["05-layer-bow"] = frame(
    "#1B2160",
    '<g fill="#8C96FF"><rect x="242" y="200" width="28" height="214" rx="14"/>'
    '<rect x="256" y="330" width="60" height="28" rx="10"/><rect x="256" y="372" width="42" height="28" rx="10"/></g>'
    '<g transform="translate(256,200) scale(0.86)">'
    + top(WHITE, 'mask="url(#hole)"') + "</g>",
    defs='<mask id="hole" maskUnits="userSpaceOnUse" x="-600" y="-600" width="1200" height="1200">'
    '<rect x="-600" y="-600" width="1200" height="1200" fill="#fff"/><circle cx="0" cy="-34" r="24" fill="#000"/></mask>',
)

# 06 stack with a key badge
icons["06-key-badge"] = frame(
    BLUE,
    stack(WHITE, PERI, 236, 236, 0.9)
    + f'<circle cx="372" cy="372" r="74" fill="{NAVY}" stroke="{BLUE}" stroke-width="14"/>'
    + key(WHITE, "translate(372,372) rotate(-45) scale(0.38) translate(-70,-10)"),
)

# 07 keyhole window showing the stack
icons["07-keyhole-window"] = frame(
    NAVY,
    f'<g fill="{WHITE}"><circle cx="256" cy="206" r="104"/>'
    f'<polygon points="216,280 296,280 326,404 186,404" stroke="{WHITE}" stroke-width="28" stroke-linejoin="round"/></g>'
    + stack(BLUE, PERI2, 256, 206, 0.58),
)

# 08 folder with a keyhole
icons["08-locked-folder"] = frame(
    BLUE,
    f'<polygon points="132,150 212,150 240,178 380,178 380,350 132,350" fill="{PERI}" stroke="{PERI}" stroke-width="24" stroke-linejoin="round"/>'
    f'<rect x="114" y="208" width="284" height="170" rx="22" fill="{WHITE}" mask="url(#kh)"/>',
    defs=mask_keyhole("kh", 256, 268, 1.25),
)

# 09 the desktop icon's three bars become a key
icons["09-bars-key"] = frame(
    "#1F5BD6",
    f'<path fill="{WHITE}" fill-rule="evenodd" d="{ring(166, 256, 70, 30)}"/>'
    f'<rect x="226" y="240" width="176" height="32" rx="16" fill="{WHITE}"/>'
    f'<rect x="250" y="180" width="152" height="32" rx="16" fill="{PERI}"/>'
    f'<rect x="304" y="262" width="38" height="62" rx="12" fill="{WHITE}"/>'
    f'<rect x="358" y="262" width="44" height="46" rx="12" fill="{WHITE}"/>',
)

# 10 diagonal key, the stack sits inside the bow
icons["10-bow-holds-stack"] = frame(
    NAVY,
    f'<g transform="rotate(45,176,176)"><rect x="84" y="84" width="184" height="184" rx="58" fill="{WHITE}"/><rect x="112" y="112" width="128" height="128" rx="36" fill="{NAVY}"/>'
    f'<g fill="{WHITE}"><rect x="260" y="162" width="186" height="28" rx="14"/>'
    '<rect x="408" y="176" width="38" height="52" rx="10"/><rect x="360" y="176" width="32" height="38" rx="10"/></g></g>'
    + stack(WHITE, PERI2, 176, 176, 0.4),
    deco=circ(512, 512, 230, "#1D2366"),
)

# 11 R monogram: stem is a key shaft, bowl is the bow
icons["11-r-key"] = frame(
    BLUE,
    f'<g fill="none" stroke="{WHITE}" stroke-width="46" stroke-linecap="round" stroke-linejoin="round">'
    '<path d="M206,384 V150 H282 a64,64 0 0 1 0,128 H206"/></g>'
    f'<path d="M282,278 L338,384" fill="none" stroke="{PERI}" stroke-width="46" stroke-linecap="round"/>'
    f'<g fill="{WHITE}"><rect x="140" y="318" width="60" height="26" rx="10"/><rect x="154" y="358" width="46" height="26" rx="10"/></g>',
)

# 12 two layers linked: phone and PC
icons["12-linked-layers"] = frame(
    BLUE,
    f'<path d="M196,300 C196,246 316,266 316,212" fill="none" stroke="{PERI}" stroke-width="14" stroke-linecap="round" stroke-dasharray="1 26"/>'
    + f'<g transform="translate(172,320) scale(0.74)">{top(PERI)}</g>'
    + f'<g transform="translate(340,206) scale(0.74)">{top(WHITE)}</g>',
)

# 13 stack with a remote signal above
icons["13-signal-stack"] = frame(
    NAVY,
    stack(WHITE, PERI2, 256, 312, 0.78)
    + f'<g fill="none" stroke-width="20" stroke-linecap="round">'
    f'<path d="M210,190 A65,65 0 0 1 302,190" stroke="{PERI}"/>'
    f'<path d="M180,160 A108,108 0 0 1 332,160" stroke="{PERI2}"/></g>',
)

# 14 keyring around the stack
icons["14-keyring"] = frame(
    BLUE,
    f'<path d="M352,118 A168,168 0 1 1 286,91" fill="none" stroke="{PERI}" stroke-width="20" stroke-linecap="round"/>'
    + stack(WHITE, PERI, 256, 262, 0.8),
)

# 15 isometric drive with a keyhole on its face
icons["15-iso-cube"] = frame(
    NAVY,
    '<g stroke-width="14" stroke-linejoin="round">'
    f'<polygon points="256,118 370,180 256,242 142,180" fill="{WHITE}" stroke="{WHITE}"/>'
    f'<polygon points="142,180 256,242 256,384 142,322" fill="{PERI}" stroke="{PERI}"/>'
    f'<polygon points="256,242 370,180 370,322 256,384" fill="{PERI2}" stroke="{PERI2}"/></g>'
    + f'<g transform="matrix(1.15,-0.63,0,1.15,313,268)">{keyhole(NAVY, 0, -20, 1)}</g>',
)

# 16 fanned file cards, the front one carries a keyhole
icons["16-card-fan"] = frame(
    BLUE,
    f'<rect x="186" y="136" width="140" height="190" rx="20" fill="{PERI2}" transform="rotate(-14,256,420)"/>'
    f'<rect x="186" y="136" width="140" height="190" rx="20" fill="{PERI}" transform="rotate(14,256,420)"/>'
    f'<rect x="186" y="128" width="140" height="200" rx="20" fill="{WHITE}"/>'
    + keyhole(BLUE, 256, 216, 1.15),
)

# 17 padlock whose body is the stack
icons["17-padlock-stack"] = frame(
    NAVY,
    f'<path d="M198,262 V190 a58,58 0 0 1 116,0 V262" fill="none" stroke="{PERI}" stroke-width="30" stroke-linecap="round"/>'
    + stack(WHITE, PERI2, 256, 304, 0.95),
)

# 18 the current mobile chevron with a key bow at its peak
icons["18-chevron-bow"] = frame(
    "#E6F1FC",
    '<polyline points="150,396 256,214 362,396" fill="none" stroke="#1A73E8" stroke-width="62" stroke-linecap="round" stroke-linejoin="round"/>'
    f'<path fill="#1A73E8" fill-rule="evenodd" d="{ring(256, 152, 62, 28)}"/>',
)

# 19 nested frames receding to a keyhole: reaching into another machine
icons["19-tunnel"] = frame(
    NAVY,
    '<g fill="none" stroke-width="18">'
    f'<rect x="96" y="96" width="320" height="320" rx="72" stroke="#2A3196"/>'
    f'<rect x="146" y="146" width="220" height="220" rx="50" stroke="{INDIGO}"/>'
    f'<rect x="194" y="194" width="124" height="124" rx="30" stroke="{PERI2}"/></g>'
    + keyhole(WHITE, 256, 244, 1.05),
)

# 20 phone showing the stack
icons["20-phone"] = frame(
    BLUE,
    f'<rect x="164" y="88" width="184" height="336" rx="40" fill="{WHITE}"/>'
    f'<rect x="182" y="124" width="148" height="264" rx="18" fill="{NAVY}"/>'
    f'<rect x="232" y="102" width="48" height="10" rx="5" fill="#C9CEFF"/>'
    + stack(WHITE, PERI2, 256, 256, 0.56),
)

# 21 phone and PC bridged by a key
icons["21-bridge"] = frame(
    NAVY,
    f'<rect x="92" y="180" width="88" height="152" rx="18" fill="{PERI}"/>'
    f'<rect x="316" y="198" width="112" height="86" rx="14" fill="{WHITE}"/>'
    f'<rect x="352" y="282" width="40" height="30" fill="{WHITE}"/><rect x="334" y="306" width="76" height="16" rx="8" fill="{WHITE}"/>'
    + key(PERI2, "translate(200,256) scale(0.5)", R=44, r=18, length=230),
)

# 22 light background, keyhole layer
icons["22-light"] = frame(
    "#F2F5FF",
    stack(BLUE, "#9DB6FF", top_extra='mask="url(#kh)"'),
    defs=mask_keyhole("kh", 0, -52, 1.15),
)

# 23 monoline, works as Android themed icon
icons["23-monoline"] = frame(
    DEEP,
    '<g transform="translate(256,256)" fill="none" stroke="#fff" stroke-width="22" stroke-linejoin="round" stroke-linecap="round">'
    '<polygon points="0,-102 116,-42 0,20 -116,-42"/><polyline points="-116,32 0,92 116,32"/></g>'
    + keyhole(WHITE, 256, 192, 0.8),
)

# 24 wordmark from the app header
icons["24-wordmark"] = frame(
    BLUE,
    f'<g fill="none" stroke="{WHITE}" stroke-width="16" stroke-linecap="round">'
    '<circle cx="196" cy="176" r="32"/><path d="M228,176 H326 M298,176 V204 M326,176 V198"/></g>'
    f'<text x="256" y="364" text-anchor="middle" font-family="Inter, DejaVu Sans, sans-serif" font-weight="800" font-size="132" letter-spacing="8" fill="{WHITE}">RFE</text>',
)

# 25 key with stacked layers behind it (depth = layers)
icons["25-layered-key"] = frame(
    NAVY,
    key("#343CBF", "translate(196,286) scale(1.05)")
    + key(PERI2, "translate(178,268) scale(1.05)")
    + key(WHITE, "translate(160,250) scale(1.05)"),
)

# 26 isometric tile grid: one tile is locked
icons["26-tile-grid"] = frame(
    BLUE,
    f'<g transform="translate(256,196) scale(0.52)">{top(WHITE)}</g>'
    f'<g transform="translate(190,256) scale(0.52)">{top(PERI)}</g>'
    f'<g transform="translate(322,256) scale(0.52)">{top(PERI)}</g>'
    f'<g transform="translate(256,316) scale(0.52)">{top(NAVY)}</g>'
    + f'<g transform="matrix(0.9,0,0,0.5,256,316)">{keyhole(WHITE, 0, -28, 1)}</g>',
)

# 27 folder whose tab is a key bit
icons["27-tab-bit"] = frame(
    NAVY,
    f'<g fill="{PERI}"><rect x="118" y="142" width="44" height="70" rx="12"/>'
    '<rect x="172" y="162" width="34" height="50" rx="12"/><rect x="216" y="150" width="40" height="62" rx="12"/></g>'
    f'<rect x="108" y="190" width="296" height="190" rx="26" fill="{WHITE}"/>'
    + keyhole(NAVY, 256, 270, 1.4),
)

# 28 a key pinned through the stack
icons["28-pinned"] = frame(
    BLUE,
    f'<path fill="{NAVY}" fill-rule="evenodd" d="{ring(256, 116, 44, 18)}"/>'
    f'<g fill="{NAVY}"><rect x="242" y="150" width="28" height="262" rx="14"/>'
    '<rect x="256" y="356" width="48" height="22" rx="8"/><rect x="256" y="388" width="34" height="22" rx="8"/></g>'
    + stack(WHITE, PERI, 256, 262, 0.8),
)

# 29 coin with a key, the bow holds a tile
icons["29-coin"] = frame(
    NAVY,
    circ(256, 256, 172, BLUE)
    + key(WHITE, "translate(256,256) rotate(-40) scale(0.98) translate(-80,-6)", R=58, r=36)
    + f'<g transform="translate(256,256) rotate(-40) translate(-80,-6) rotate(40) scale(0.27)">{top(WHITE)}</g>',
)

# 30 the stack as the bow of a diagonal key
icons["30-stack-key"] = frame(
    "#141A4A",
    f'<g transform="rotate(45,256,256)" fill="{PERI2}"><rect x="232" y="242" width="200" height="28" rx="14"/>'
    '<rect x="394" y="256" width="38" height="50" rx="10"/><rect x="348" y="256" width="32" height="36" rx="10"/></g>'
    + stack(WHITE, PERI, 196, 196, 0.66),
    deco=circ(0, 0, 200, "#1C2260"),
)

for name, svg in icons.items():
    with open(os.path.join(OUT, f"{name}.svg"), "w") as f:
        f.write(svg)
print(len(icons))
