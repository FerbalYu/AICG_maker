"""Pre-degrade a reference still into an 80s cheap-video look so the image model inherits that texture.

Seedream weights the reference image's rendering style very heavily, so prompt-only style words lose.
Degrading the input first is the reliable lever.

Usage: python scripts/ref-80s-degrade.py <in.png> <out.png>
"""
import sys
from PIL import Image, ImageEnhance, ImageFilter
import numpy as np


def degrade(path_in: str, path_out: str) -> None:
    src = Image.open(path_in).convert("RGB")
    w, h = src.size

    # 1. cheap sensor: shoot at ~40% resolution then upscale back -> soft, mushy detail
    small = src.resize((max(1, int(w * 0.4)), max(1, int(h * 0.4))), Image.LANCZOS)
    img = small.resize((w, h), Image.BILINEAR)

    # 2. chromatic aberration: shift R left / B right by 1px (VHS colour fringing)
    r, g, b = img.split()
    r = r.transform(r.size, Image.AFFINE, (1, 0, -1.5, 0, 1, 0), resample=Image.BILINEAR)
    b = b.transform(b.size, Image.AFFINE, (1, 0, 1.5, 0, 1, 0), resample=Image.BILINEAR)
    img = Image.merge("RGB", (r, g, b))

    # 3. tape softness + slight vertical smear
    img = img.filter(ImageFilter.GaussianBlur(0.9))

    arr = np.asarray(img).astype(np.float32)

    # 4. muted, warm, low-contrast 80s print/tape colour
    grey = arr.mean(axis=2, keepdims=True)
    arr = grey + (arr - grey) * 0.62                     # desaturate
    arr = arr * np.array([1.06, 1.00, 0.90], np.float32)  # warm cast
    arr = 128 + (arr - 128) * 0.80                        # flatten contrast
    arr = arr * 0.94 + 18                                 # lifted blacks, hazy

    # 5. heavy film grain
    rng = np.random.default_rng(80)
    arr += rng.normal(0, 13.0, arr.shape).astype(np.float32)

    # 6. horizontal tape streaks on a few random scanlines
    for y in rng.choice(h, size=max(1, h // 22), replace=False):
        arr[y] += rng.normal(0, 9.0, (w, 3)).astype(np.float32)

    # 7. vignette
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt(((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2)
    arr *= (1.0 - 0.22 * np.clip(d - 0.45, 0, None) / 1.1)[..., None]

    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

    # 8. sharpen the mush back just enough to read as "cheap camera", not "broken file"
    out = ImageEnhance.Sharpness(out).enhance(1.25)
    out.save(path_out, "PNG")
    print(f"saved {path_out} {out.size}")


if __name__ == "__main__":
    degrade(sys.argv[1], sys.argv[2])
