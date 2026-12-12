"""Draws vn-cards's icons with Pillow: "ả ã" (hỏi and ngã, the two tone marks most often mixed up) in white on blue.
iOS takes the icon once, when the app is added to the Home Screen, and changing it later means a new Home Screen copy
with empty storage: settle the icon before the first add.
Needs a font with Vietnamese letters (Segoe UI on Windows; DejaVu Sans elsewhere). The PNGs are committed, so the
font is only needed to redraw them. Run: python tools/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024
BG = (27, 100, 190, 255)  # the app's accent blue
INK = (255, 255, 255, 255)
TEXT = "ả ã"
FONTS = [Path("C:/Windows/Fonts/segoeuib.ttf"), Path("C:/Windows/Fonts/arialbd.ttf"),
         Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"), Path("/Library/Fonts/Arial Bold.ttf")]


def font(size: int) -> ImageFont.FreeTypeFont:
    for f in FONTS:
        if f.exists():
            return ImageFont.truetype(str(f), size)
    raise SystemExit("No font with Vietnamese letters found: add one to FONTS")


def draw(scale: float) -> Image.Image:
    """The letters, centred and scaled (maskable icons keep the mark inside the middle 80%)."""
    im = Image.new("RGBA", (S, S), BG)
    d = ImageDraw.Draw(im)
    f = font(int(S * 0.50 * scale))
    l, t, r, b = d.textbbox((0, 0), TEXT, font=f)
    d.text(((S - (r - l)) / 2 - l, (S - (b - t)) / 2 - t), TEXT, font=f, fill=INK)
    return im


def main() -> None:
    OUT.mkdir(exist_ok=True)
    full, safe = draw(1.0), draw(0.8)
    for name, im, size in [("icon-192.png", full, 192), ("icon-512.png", full, 512),
                           ("icon-512-maskable.png", safe, 512), ("apple-touch-icon.png", full, 180)]:
        im.resize((size, size), Image.LANCZOS).convert("RGB").save(OUT / name, optimize=True)
        print("wrote", OUT / name)


if __name__ == "__main__":
    main()
