#!/usr/bin/env python3
"""Generate crisp, supersampled LumiNote Pro Android launcher icons (square + round)."""
import os
from PIL import Image, ImageDraw

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
RES_DIR = os.path.join(BASE_DIR, "res")

SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}


def draw_icon(size: int, circular: bool = False) -> Image.Image:
    scale = 4
    S = size * scale
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    pad = int(S * 0.05)
    box = [pad, pad, S - pad, S - pad]
    radius = int(S * 0.22)

    # Create mask for rounded square or circle
    mask = Image.new("L", (S, S), 0)
    md = ImageDraw.Draw(mask)
    if circular:
        md.ellipse(box, fill=255)
    else:
        md.rounded_rectangle(box, radius=radius, fill=255)

    # Paper layer
    card = Image.new("RGBA", (S, S), (255, 253, 245, 255))
    cd = ImageDraw.Draw(card)

    # ColorNote warm gold top bar (gradient effect)
    bar_h = int(S * 0.33)
    for y in range(bar_h):
        t = y / max(1, bar_h - 1)
        r = int(255 * (1 - t) + 229 * t)
        g = int(216 * (1 - t) + 169 * t)
        b = int(77 * (1 - t) + 0 * t)
        cd.line([(0, y), (S, y)], fill=(r, g, b, 255))

    # Subtle separator under gold bar
    cd.rectangle([0, bar_h, S, bar_h + int(S * 0.012)], fill=(215, 165, 20, 255))

    # Ruled paper lines + Apple/ColorNote checklist items
    rows = [
        (0.49, (229, 169, 0, 255), True, 0.48),
        (0.66, (44, 194, 107, 255), True, 0.39),
        (0.82, (192, 184, 170, 255), False, 0.32),
    ]
    for ry, color, checked, width_ratio in rows:
        cy = int(S * ry)
        cx = int(S * 0.25)
        cr = int(S * 0.048)

        # Subtle ruled line
        cd.line([(int(S * 0.14), cy + int(S * 0.075)), (int(S * 0.86), cy + int(S * 0.075))],
                fill=(232, 226, 214, 255), width=max(2, int(S * 0.01)))

        if checked:
            cd.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=color)
            # Crisp white checkmark
            pts = [
                (cx - int(cr * 0.45), cy + int(cr * 0.02)),
                (cx - int(cr * 0.1), cy + int(cr * 0.36)),
                (cx + int(cr * 0.5), cy - int(cr * 0.34)),
            ]
            cd.line(pts, fill=(255, 255, 255, 255), width=max(3, int(S * 0.022)), joint="curve")
        else:
            cd.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], outline=color, width=max(3, int(S * 0.02)))

        # Text bar
        tx1 = int(S * 0.36)
        tx2 = tx1 + int(S * width_ratio)
        th = int(S * 0.036)
        bar_alpha = 215 if checked else 120
        cd.rounded_rectangle([tx1, cy - th, tx2, cy + th], radius=th, fill=(44, 44, 46, bar_alpha))

    img.paste(card, (0, 0), mask)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def main():
    for folder, sz in SIZES.items():
        out_dir = os.path.join(RES_DIR, folder)
        os.makedirs(out_dir, exist_ok=True)
        draw_icon(sz, circular=False).save(os.path.join(out_dir, "ic_launcher.png"), "PNG")
        draw_icon(sz, circular=True).save(os.path.join(out_dir, "ic_launcher_round.png"), "PNG")
    print(f"✅ Generated {len(SIZES) * 2} crisp Android launcher icons!")


if __name__ == "__main__":
    main()
