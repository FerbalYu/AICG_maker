# 把重制的高清头贴回三视图的「到肩大头照」槽位。
#
# 为什么这么做而不是直接在画布上重画：整张 2268x972 只能一次性生成，模型对版式的
# 服从度有限；头肩照是唯一一块可以单独重制再贴回去的区域（纯白背景、独立成块）。
#
# 三个细节决定了贴回去看不出来：
#   1. 先擦掉旧头，用**同一张图下方的真实背景**当补丁——背景不是纯白，有轻微暗角与颗粒，
#      用纯白填会留一个白框，用邻近像素平铺则连颗粒都对得上。
#   2. 只贴头部内容（按非白蒙版羽化），不贴整块矩形，避免把新头的纯白底铺成亮方块。
#   3. 缩放按内容**高度**对齐旧槽位、水平居中，槽位占位与旧头完全一致。
#
# Usage: python scripts/paste-head-into-sheet.py <sheet> <head> <out> [目标槽位 x0 y0 w h]
from PIL import Image, ImageFilter
import numpy as np
import sys


def content_bbox(image: Image.Image, threshold: int = 244):
    lum = np.asarray(image.convert('RGB')).astype(np.int16).mean(axis=2)
    mask = lum < threshold
    rows = np.where(mask.sum(axis=1) > 2)[0]
    cols = np.where(mask.sum(axis=0) > 2)[0]
    return int(cols.min()), int(rows.min()), int(cols.max()), int(rows.max())


def main() -> None:
    sheet_path, head_path, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
    slot = [int(v) for v in sys.argv[4:8]] if len(sys.argv) >= 8 else [55, 16, 368, 384]
    tx0, ty0, tw, th = slot

    sheet = Image.open(sheet_path).convert('RGB')
    head_src = Image.open(head_path).convert('RGB')

    gx0, gy0, gx1, gy1 = content_bbox(head_src)
    head = head_src.crop((gx0, gy0, gx1 + 1, gy1 + 1))
    scale = th / head.height
    head = head.resize((max(1, round(head.width * scale)), th), Image.LANCZOS)

    # 擦掉旧头：补丁取自同图下方同一列带的真实背景（尺寸一致，颗粒/暗角沿用）。
    erase = (tx0 - 5, ty0 - 6, tx0 + tw + 6, ty0 + th + 7)
    ew, eh = erase[2] - erase[0], erase[3] - erase[1]
    patch = sheet.crop((0, min(sheet.height - eh, erase[3] + 20), ew, min(sheet.height, erase[3] + 20 + eh)))
    sheet.paste(patch.resize((ew, eh), Image.LANCZOS), (erase[0], erase[1]))

    # 蒙版：新头的非白内容，边缘线性过渡再轻微羽化，避免锯齿与白边。
    #
    # 阈值必须相对**新头自己测出来的底色**，不能写死 250：gpt-image 的「纯白」底
    # 实测在 246–252 之间浮动，写死阈值会把整块底当成半透明，贴上去就是一层白雾方块。
    rgb = np.asarray(head.convert('RGB')).astype(np.float32)
    border = np.concatenate([rgb[0:3].reshape(-1, 3), rgb[-3:].reshape(-1, 3),
                             rgb[:, 0:3].reshape(-1, 3), rgb[:, -3:].reshape(-1, 3)])
    bg = float(np.median(border.mean(axis=1)))
    lum = rgb.mean(axis=2)
    alpha = np.clip((bg - 3.0 - lum) / 7.0, 0.0, 1.0)
    mask = Image.fromarray((alpha * 255).astype(np.uint8), 'L').filter(ImageFilter.GaussianBlur(0.6))
    print(f'head background measured at {bg:.1f}; opaque below {bg - 10:.1f}')

    center_x = tx0 + tw // 2
    paste_x = center_x - head.width // 2
    sheet.paste(head, (paste_x, ty0), mask)
    sheet.save(out_path)
    print(f'head content {gx1 - gx0 + 1}x{gy1 - gy0 + 1} -> {head.width}x{head.height} '
          f'pasted at ({paste_x},{ty0}) over slot {slot}; saved {out_path}')


if __name__ == '__main__':
    main()
