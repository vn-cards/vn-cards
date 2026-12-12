"""Draws vn-cards's icons with Pillow: two flashcards fanned out on the app's blue, "ả" on the front card and "ã"
on the back (hỏi and ngã, the two tone marks most often mixed up). The tone marks are blue, the letters ink.
iOS takes the icon once, when the app is added to the Home Screen, and changing it later means a new Home Screen copy
with empty storage: back up first, restore after.
Needs a font with Vietnamese letters (Segoe UI on Windows; DejaVu Sans elsewhere). The PNGs are committed, so the
font is only needed to redraw them. Run: python tools/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024
BLUE = (27, 100, 190, 255)  # the app's accent blue
WHITE = (255, 255, 255, 255)
PALE = (214, 230, 250, 255)  # the back card
INK = (22, 22, 22, 255)
CARD_W, CARD_H = 400, 540
# (fill, rotation in degrees, centre, letter, the same letter without its tone mark)
CARDS = [(PALE, -10, (690, 400), "ã", "a"), (WHITE, 8, (350, 620), "ả", "a")]  # back first
FONTS = [Path("C:/Windows/Fonts/segoeuib.ttf"), Path("C:/Windows/Fonts/arialbd.ttf"),
         Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"), Path("/Library/Fonts/Arial Bold.ttf")]


def font(size: int) -> ImageFont.FreeTypeFont:
    for f in FONTS:
        if f.exists():
            return ImageFont.truetype(str(f), size)
    raise SystemExit("No font with Vietnamese letters found: add one to FONTS")


def fit_font(text: str, max_w: int, max_h: int) -> ImageFont.FreeTypeFont:
    """The largest size, from 0.44 of the icon down, whose ink fits max_w × max_h."""
    d = ImageDraw.Draw(Image.new("L", (8, 8)))
    size = int(S * 0.44)
    while size > 40:
        f = font(size)
        l, t, r, b = d.textbbox((0, 0), text, font=f)
        if r - l <= max_w and b - t <= max_h:
            return f
        size -= 8
    return font(size)


def card(fill, angle, centre, letter, bare) -> Image.Image:
    """One card on a clear layer: the whole letter in blue, then the bare letter over it in ink, so only the
    tone mark stays blue."""
    cx, cy = centre
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    box = (cx - CARD_W // 2, cy - CARD_H // 2, cx + CARD_W // 2, cy + CARD_H // 2)
    d.rounded_rectangle(box, radius=60, fill=fill)
    f = fit_font(letter, CARD_W - 120, CARD_H - 140)
    l, t, r, b = d.textbbox((0, 0), letter, font=f)
    x = box[0] + (CARD_W - (r - l)) / 2 - l
    y = box[1] + (CARD_H - (b - t)) / 2 - t
    d.text((x, y), letter, font=f, fill=BLUE)
    d.text((x, y), bare, font=f, fill=INK)
    return layer.rotate(angle, resample=Image.BICUBIC, center=centre)


def draw(scale: float) -> Image.Image:
    """The cards on blue, scaled about the centre (a maskable icon keeps the mark inside the circle of radius 40%;
    at 0.76 the back card's far corner just fits)."""
    cards = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    for c in CARDS:
        cards.alpha_composite(card(*c))
    im = Image.new("RGBA", (S, S), BLUE)
    if scale != 1.0:
        n = round(S * scale)
        cards = cards.resize((n, n), Image.LANCZOS)
    im.alpha_composite(cards, ((S - cards.width) // 2, (S - cards.height) // 2))
    return im


def main() -> None:
    OUT.mkdir(exist_ok=True)
    full, safe = draw(1.0), draw(0.76)
    for name, im, size in [("icon-192.png", full, 192), ("icon-512.png", full, 512),
                           ("icon-512-maskable.png", safe, 512), ("apple-touch-icon.png", full, 180)]:
        im.resize((size, size), Image.LANCZOS).convert("RGB").save(OUT / name, optimize=True)
        print("wrote", OUT / name)


if __name__ == "__main__":
    main()
