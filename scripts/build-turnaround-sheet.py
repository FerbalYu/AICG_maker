# 本地规范化拼版：把「高清头肩照 + 正面/侧面/背面无头体块」排成一张 2268x972 的角色设计表。
#
# 为什么在本地排而不是再花一次生图：单次生成的版式服从度实测不可靠（四块挤在一起、
# 间距不匀、头肩照偏小、背面被裁），而「等身高、等间距、基线对齐」本来就是纯几何问题。
# 模型负责出人体，版式交给这段代码，结果 100% 确定，且不再花钱。
#
# 版式取自用户给的即梦例子（2268x972）：头肩照占满整高并出血在左，三个体块头切出画外、
# 脚在底边，四块几乎铺满整宽。
#
# Usage: python scripts/build-turnaround-sheet.py <head.png> <bodiesDir> <outDir> [contentHeight]
import os
import sys

from PIL import Image, ImageEnhance, ImageFilter
import numpy as np

CANVAS = (2268, 972)
BG_TARGET = 250.0  # 统一底色（原始素材的「白」实测在 240–252 之间浮动）


def content_bbox(image: Image.Image, threshold: int = 238, min_run: int = 3):
    lum = np.asarray(image.convert('RGB')).astype(np.int16).mean(axis=2)
    mask = lum < threshold
    rows = np.where(mask.sum(axis=1) > min_run)[0]
    cols = np.where(mask.sum(axis=0) > min_run)[0]
    return int(cols.min()), int(rows.min()), int(cols.max()), int(rows.max())


def background_level(image: Image.Image) -> float:
    """取边框一圈的中位亮度当「这块素材的白」。"""
    rgb = np.asarray(image.convert('RGB')).astype(np.float32)
    border = np.concatenate([rgb[:3].reshape(-1, 3), rgb[-3:].reshape(-1, 3),
                             rgb[:, :3].reshape(-1, 3), rgb[:, -3:].reshape(-1, 3)])
    return float(np.median(border.mean(axis=1)))


def normalize_background(image: Image.Image) -> Image.Image:
    """把每块素材的底色折到同一档，否则逐块拼起来会看到深浅不同的矩形。"""
    level = background_level(image)
    if level <= 1:
        return image
    gain = BG_TARGET / level
    arr = np.asarray(image.convert('RGB')).astype(np.float32) * gain
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), 'RGB')


def grade_80s(image: Image.Image) -> Image.Image:
    """轻量 80 年代质感：降饱和、暖调、压对比、加颗粒与暗角。刻意做得克制——
    头肩照是单独重制的高清头，重颗粒会把它白做。"""
    out = ImageEnhance.Color(image).enhance(0.88)
    out = ImageEnhance.Contrast(out).enhance(0.94)
    arr = np.asarray(out).astype(np.float32)
    arr[:, :, 0] *= 1.03
    arr[:, :, 2] *= 0.975
    rng = np.random.default_rng(80)
    # 先在高分辨率上加颗粒再缩回，颗粒更接近胶片而不是像素噪点
    h, w = arr.shape[:2]
    big = np.asarray(Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), 'RGB')
                     .resize((w * 2, h * 2), Image.LANCZOS)).astype(np.float32)
    big += rng.normal(0, 5.0, big.shape).astype(np.float32)
    out = Image.fromarray(np.clip(big, 0, 255).astype(np.uint8), 'RGB').resize((w, h), Image.LANCZOS)
    # 暗角
    yy, xx = np.mgrid[0:h, 0:w]
    cx, cy = w / 2.0, h / 2.0
    r = np.sqrt(((xx - cx) / cx) ** 2 + ((yy - cy) / cy) ** 2) / np.sqrt(2)
    vig = (1.0 - 0.10 * np.clip(r, 0, 1) ** 1.6)[:, :, None]
    arr = np.asarray(out).astype(np.float32) * vig
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), 'RGB')


def border_connected_background(image: Image.Image, scale: int = 4, threshold: int = 234) -> np.ndarray:
    """返回浮点前景蒙版：0 = 与画布边界连通的背景，1 = 人物。

    为什么不能只用亮度阈值：素材自带暗角，背景可以暗到 ~238，而皮肤高光能亮到 ~245，
    两个区间重叠——纯阈值必然二选一，要么留矩形，要么在脸上打洞（两种都试过了）。
    真正区分它们的是**连通性**：背景一定连着画面边界。这里在 1/4 分辨率上从边界
    反复膨胀求连通背景（快），再上采样回全分辨率，边缘天然带羽化。
    """
    small = image.convert('L').resize((max(1, image.width // scale), max(1, image.height // scale)), Image.BOX)
    lum = np.asarray(small).astype(np.float32)
    candidate = lum > threshold
    seed = np.zeros_like(candidate)
    seed[:2, :] = seed[-2:, :] = seed[:, :2] = seed[:, -2:] = True
    bg = candidate & seed
    for _ in range(max(lum.shape) * 2):
        grow = bg.copy()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            grow |= np.roll(np.roll(bg, dy, axis=0), dx, axis=1)
        grow &= candidate
        if grow.sum() == bg.sum():
            break
        bg = grow
    soft = Image.fromarray((bg * 255).astype(np.uint8), 'L').resize(image.size, Image.BILINEAR)
    alpha = 1.0 - np.asarray(soft).astype(np.float32) / 255.0
    # 明确是人的像素一定不透（1/4 分辨率的连通域边缘不能啃到人物本体）
    lum_full = np.asarray(image.convert('L')).astype(np.float32)
    guard = np.clip((228.0 - lum_full) / 10.0, 0.0, 1.0)
    return np.maximum(alpha, guard)


def main() -> None:
    head_path, bodies_dir, out_dir = sys.argv[1], sys.argv[2], sys.argv[3]
    content_height = int(sys.argv[4]) if len(sys.argv) > 4 else 952
    os.makedirs(out_dir, exist_ok=True)

    sources = [('head', Image.open(head_path))]
    for name in ('front', 'side', 'back'):
        sources.append((name, Image.open(os.path.join(bodies_dir, f'body-{name}.png'))))

    prepared = []
    for name, image in sources:
        image = normalize_background(image.convert('RGB'))
        x0, y0, x1, y1 = content_bbox(image)
        scale = content_height / (y1 - y0 + 1)
        image = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.LANCZOS)
        x0, y0, x1, y1 = content_bbox(image)
        # 只贴内容：直接贴整个矩形会把各块素材自带的暗角与底色差一起贴上去，
        # 结果就是四个看得见的浅灰矩形。蒙版用「与边界连通的背景」判定。
        alpha = border_connected_background(image)
        mask = Image.fromarray((alpha * 255).astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(0.5))
        prepared.append({'name': name, 'image': image, 'mask': mask,
                         'cw': x1 - x0 + 1, 'x0': x0, 'y0': y0})

    used = sum(p['cw'] for p in prepared)
    gap = (CANVAS[0] - used) / (len(prepared) - 1)
    if gap < 8:  # 挤不下就整体缩一档，宁可小一点也不让相邻两块贴住
        shrink = (CANVAS[0] - 8 * (len(prepared) - 1)) / used
        content_height = int(content_height * shrink)
        return main_with_height(head_path, bodies_dir, out_dir, content_height, __file__)

    canvas = Image.new('RGB', CANVAS, (int(BG_TARGET),) * 3)
    cursor = 0.0
    for item in prepared:
        canvas.paste(item['image'], (round(cursor) - item['x0'], 10 - item['y0']), item['mask'])
        print(f"{item['name']:5s} 内容宽 {item['cw']:4d}px -> x {round(cursor)}–{round(cursor) + item['cw']}")
        cursor += item['cw'] + gap

    canvas.save(os.path.join(out_dir, 'sheet-clean.png'))
    grade_80s(canvas).save(os.path.join(out_dir, 'sheet-80s.png'))
    for name in ('sheet-clean', 'sheet-80s'):
        Image.open(os.path.join(out_dir, f'{name}.png')).convert('RGB').save(
            os.path.join(out_dir, f'{name}.jpg'), quality=95, subsampling=0)
    print(f"内容总宽 {used}px，间距 {gap:.1f}px -> {out_dir}")


def main_with_height(head_path, bodies_dir, out_dir, content_height, _):
    sys.argv = [sys.argv[0], head_path, bodies_dir, out_dir, str(content_height)]
    return main()


if __name__ == '__main__':
    main()
