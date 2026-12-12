"""
Prepare clean transparent PNG shirts for Mode 1 (MediaPipe Pose AR Real-Time Try-On).
- Removes solid white/light studio backgrounds via flood-fill + feathered anti-aliased alpha
  for real flat-lay shirts (e.g. images/onana-goalkeeper-2024-25-front.png and any image you
  drop into webdesign/images/tryon-raw/<product-id>.png|jpg|webp).
- Generates crisp, accurate transparent jersey PNGs for any remaining products that don't yet
  have a flat-lay photo in images/tryon-raw/, so ALL 8 jerseys work cleanly in AR Mode 1 on Day 1!
"""

from __future__ import annotations

from collections import deque
from pathlib import Path
from typing import Tuple

from PIL import Image, ImageDraw, ImageFilter, ImageFont

BACKEND_DIR = Path(__file__).resolve().parent
WEBDESIGN_DIR = BACKEND_DIR.parent / "webdesign"
RAW_DIR = WEBDESIGN_DIR / "images" / "tryon-raw"
OUT_DIR = WEBDESIGN_DIR / "images" / "tryon"


def remove_edge_background(img: Image.Image, tolerance: int = 34) -> Image.Image:
    """Flood-fill background removal starting from image borders (preserves white logos inside shirt!)."""
    rgba = img.convert("RGBA")
    w, h = rgba.size
    px = rgba.load()

    # Sample average corner color as background reference
    corners = [px[0, 0], px[w - 1, 0], px[0, h - 1], px[w - 1, h - 1]]
    bg_r = sum(c[0] for c in corners) / 4.0
    bg_g = sum(c[1] for c in corners) / 4.0
    bg_b = sum(c[2] for c in corners) / 4.0

    def is_bg(r: int, g: int, b: int) -> bool:
        dist = ((r - bg_r) ** 2 + (g - bg_g) ** 2 + (b - bg_b) ** 2) ** 0.5
        return dist <= tolerance

    visited = bytearray(w * h)
    q: deque[Tuple[int, int]] = deque()

    for x in range(w):
        for y in (0, h - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    q.append((x, y))
    for y in range(h):
        for x in (0, w - 1):
            r, g, b, _ = px[x, y]
            if is_bg(r, g, b):
                idx = y * w + x
                if not visited[idx]:
                    visited[idx] = 1
                    q.append((x, y))

    while q:
        cx, cy = q.popleft()
        px[cx, cy] = (0, 0, 0, 0)
        for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
            if 0 <= nx < w and 0 <= ny < h:
                idx = ny * w + nx
                if not visited[idx]:
                    r, g, b, _ = px[nx, ny]
                    if is_bg(r, g, b):
                        visited[idx] = 1
                        q.append((nx, ny))

    # Soften alpha edges slightly for natural AR blending
    r_ch, g_ch, b_ch, a_ch = rgba.split()
    a_ch = a_ch.filter(ImageFilter.GaussianBlur(radius=0.6))
    rgba = Image.merge("RGBA", (r_ch, g_ch, b_ch, a_ch))

    bbox = rgba.getbbox()
    if bbox:
        rgba = rgba.crop(bbox)
    return rgba


def _load_font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf",
    ]
    for fp in candidates:
        if Path(fp).exists():
            try:
                return ImageFont.truetype(fp, size)
            except Exception:
                pass
    return ImageFont.load_default()


def generate_clean_ar_jersey(
    primary: Tuple[int, int, int],
    secondary: Tuple[int, int, int],
    stripe: Tuple[int, int, int],
    text_color: Tuple[int, int, int],
    sponsor: str,
    collar: str = "crew",
    chest_band: bool = False,
    zip_front: bool = False,
    pattern_diamonds: bool = False,
) -> Image.Image:
    """Create a crisp 640x760 transparent flat-lay MU jersey PNG for immediate AR overlay."""
    w, h = 640, 760
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Jersey silhouette polygon (clean athletic shoulder + short/long sleeve cut)
    if zip_front:
        # Long-sleeve Anthem Jacket silhouette
        silhouette = [
            (225, 42), (415, 42), (515, 88), (618, 390), (540, 425),
            (485, 250), (492, 718), (148, 718), (155, 250), (100, 425),
            (22, 390), (125, 88),
        ]
    else:
        silhouette = [
            (220, 46), (420, 46), (528, 102), (612, 270), (512, 316),
            (478, 246), (488, 718), (152, 718), (162, 246), (128, 316),
            (28, 270), (112, 102),
        ]

    draw.polygon(silhouette, fill=(*primary, 248))

    # Subtle side shading for realistic 3D torso curvature
    shade = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shade)
    sdraw.polygon([(152, 250), (205, 250), (195, 718), (152, 718)], fill=(0, 0, 0, 38))
    sdraw.polygon([(435, 250), (488, 250), (488, 718), (445, 718)], fill=(0, 0, 0, 38))
    # Side flare panels (2024/25 kit detail)
    sdraw.polygon([(154, 420), (178, 420), (172, 712), (152, 712)], fill=(*secondary, 185))
    sdraw.polygon([(462, 420), (486, 420), (488, 712), (468, 712)], fill=(*secondary, 185))
    shade = shade.filter(ImageFilter.GaussianBlur(radius=6))
    # Clip shading to jersey alpha using true alpha compositing
    alpha_mask = img.split()[3]
    clipped_shade = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    clipped_shade.paste(shade, (0, 0), alpha_mask)
    img = Image.alpha_composite(img, clipped_shade)
    draw = ImageDraw.Draw(img)

    # Geometric pattern for Pre-Match Top
    if pattern_diamonds:
        pat = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        pdraw = ImageDraw.Draw(pat)
        for yy in range(70, 710, 68):
            for xx in range(110, 540, 68):
                pdraw.polygon(
                    [(xx, yy - 24), (xx + 24, yy), (xx, yy + 24), (xx - 24, yy)],
                    fill=(*secondary, 115),
                )
        clipped_pat = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        clipped_pat.paste(pat, (0, 0), alpha_mask)
        img = Image.alpha_composite(img, clipped_pat)
        draw = ImageDraw.Draw(img)

    # Third Kit chest tricolour band (Red - White - Black)
    if chest_band:
        draw.rectangle([(160, 178), (480, 212)], fill=(200, 16, 46, 250))
        draw.rectangle([(160, 212), (480, 240)], fill=(250, 247, 240, 250))
        draw.rectangle([(160, 240), (480, 274)], fill=(22, 22, 24, 250))

    # Shoulder 3 stripes
    for offset in (-12, 0, 12):
        draw.line([(125, 112 + offset), (222, 62 + offset)], fill=(*stripe, 235), width=6)
        draw.line([(515, 112 + offset), (418, 62 + offset)], fill=(*stripe, 235), width=6)

    # Collar styling
    if collar == "polo":
        draw.polygon([(215, 42), (320, 118), (262, 134), (195, 62)], fill=(*secondary, 255))
        draw.polygon([(425, 42), (320, 118), (378, 134), (445, 62)], fill=(*secondary, 255))
        draw.polygon([(238, 42), (402, 42), (320, 114)], fill=(0, 0, 0, 0))
    else:
        # Neck cutout (transparent so user's real neck shows naturally!)
        draw.pieslice([(228, -28), (412, 116)], 0, 180, fill=(0, 0, 0, 0))
        draw.arc([(226, -30), (414, 118)], 5, 175, fill=(*stripe, 240), width=8)

    # Anthem jacket zipper
    if zip_front:
        draw.line([(320, 96), (320, 718)], fill=(30, 30, 34, 220), width=5)

    # Brand mark (Right chest) & MU Crest emblem (Left chest)
    # Adidas 3 bars on viewer's left (wearer's right)
    draw.polygon([(224, 218), (236, 200), (246, 218)], fill=(*text_color, 245))
    draw.polygon([(242, 218), (258, 190), (268, 218)], fill=(*text_color, 245))
    draw.polygon([(264, 218), (284, 178), (294, 218)], fill=(*text_color, 245))

    # MU Crest badge on viewer's right (wearer's left)
    crest_cx, crest_cy = 408, 202
    draw.ellipse([(crest_cx - 28, crest_cy - 28), (crest_cx + 28, crest_cy + 28)], fill=(200, 16, 46, 255), outline=(245, 200, 76, 255), width=4)
    draw.ellipse([(crest_cx - 16, crest_cy - 16), (crest_cx + 16, crest_cy + 16)], fill=(245, 200, 76, 255))
    mu_font = _load_font(15, bold=True)
    draw.text((crest_cx, crest_cy), "MU", fill=(180, 12, 32, 255), font=mu_font, anchor="mm")

    # Sponsor text centered across chest
    if sponsor:
        sp_font = _load_font(44 if len(sponsor) <= 6 else 36, bold=True)
        if sponsor == "AIG":
            draw.rectangle([(212, 286), (428, 372)], outline=(*text_color, 248), width=6)
            draw.text((320, 329), "AIG", fill=(*text_color, 252), font=_load_font(54, bold=True), anchor="mm")
        else:
            if sponsor == "Snapdragon":
                # Emblem circle above Snapdragon
                draw.ellipse([(296, 262), (344, 310)], outline=(*text_color, 248), width=5)
                draw.text((320, 286), "S", fill=(*text_color, 250), font=_load_font(28, bold=True), anchor="mm")
                draw.text((320, 344), sponsor, fill=(*text_color, 252), font=sp_font, anchor="mm")
            else:
                draw.text((320, 326), sponsor, fill=(*text_color, 252), font=sp_font, anchor="mm")

    # Hem trim line
    draw.line([(154, 706), (486, 706)], fill=(0, 0, 0, 55), width=4)

    bbox = img.getbbox()
    if bbox:
        img = img.crop(bbox)
    return img


def main() -> None:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Process real flat-lay Onana GK jersey automatically!
    onana_src = WEBDESIGN_DIR / "images" / "onana-goalkeeper-2024-25-front.png"
    if onana_src.exists():
        cleaned = remove_edge_background(Image.open(onana_src), tolerance=36)
        cleaned.save(OUT_DIR / "mu-gk-24.png", format="PNG")
        print("[OK] Cleaned real flat-lay photo -> images/tryon/mu-gk-24.png")

    # 2. Process any flat-lay photos the user drops into webdesign/images/tryon-raw/
    raw_processed = set()
    for raw_file in RAW_DIR.iterdir():
        if raw_file.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
            pid = raw_file.stem
            cleaned = remove_edge_background(Image.open(raw_file), tolerance=36)
            cleaned.save(OUT_DIR / f"{pid}.png", format="PNG")
            raw_processed.add(pid)
            print(f"[OK] Cleaned user raw photo -> images/tryon/{pid}.png")

    # 3. Generate clean transparent AR jerseys for products not yet in tryon-raw/
    specs = {
        "mu-home-24": dict(primary=(200, 16, 46), secondary=(235, 65, 36), stripe=(255, 255, 255), text_color=(255, 255, 255), sponsor="Snapdragon"),
        "mu-away-24": dict(primary=(24, 48, 108), secondary=(36, 72, 152), stripe=(225, 232, 245), text_color=(240, 244, 252), sponsor="Snapdragon", collar="polo"),
        "mu-third-24": dict(primary=(242, 238, 224), secondary=(220, 214, 198), stripe=(36, 36, 38), text_color=(36, 36, 38), sponsor="Snapdragon", chest_band=True),
        "mu-retro-1999": dict(primary=(184, 12, 22), secondary=(255, 255, 255), stripe=(255, 255, 255), text_color=(255, 255, 255), sponsor="SHARP", collar="polo"),
        "mu-retro-2008": dict(primary=(206, 18, 34), secondary=(170, 12, 24), stripe=(255, 255, 255), text_color=(255, 255, 255), sponsor="AIG"),
        "mu-anthem-jacket": dict(primary=(192, 18, 38), secondary=(30, 30, 34), stripe=(28, 28, 32), text_color=(255, 255, 255), sponsor="", zip_front=True),
        "mu-prematch": dict(primary=(26, 22, 26), secondary=(198, 20, 46), stripe=(225, 42, 62), text_color=(255, 255, 255), sponsor="Tezos", pattern_diamonds=True),
    }

    for pid, kwargs in specs.items():
        if pid in raw_processed:
            continue
        out_file = OUT_DIR / f"{pid}.png"
        jersey = generate_clean_ar_jersey(**kwargs)
        jersey.save(out_file, format="PNG")
        print(f"[OK] Generated transparent AR jersey -> images/tryon/{pid}.png")


if __name__ == "__main__":
    main()
