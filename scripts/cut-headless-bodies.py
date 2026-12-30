# 从 2048x2048 的参考图里切出三个「无头」体块（按脖子线切），用于本地规范化拼版。
#
# 为什么要在脖子处切：例子（即梦出的那张）就是「头肩照占满整高 + 三个视图头切出画外、
# 露到脖子/锁骨」。脖子是人体最窄的一段，用「头宽 → 最窄 → 肩宽」这个宽度极小值定位，
# 比按固定比例切更稳（不同姿态的肩膀高度不一样）。
import sys
from PIL import Image
import numpy as np


def figure_mask(lum: np.ndarray, threshold: int = 192) -> np.ndarray:
    return lum < threshold


def row_widths(mask: np.ndarray) -> np.ndarray:
    return mask.sum(axis=1)


def find_neck(mask: np.ndarray, head_top: int, fraction: float) -> int:
    """下颌/脖线：按解剖比例取（头高 ≈ 身高 13.5%）。

    不用「最窄一行」定位：长发人物的发梢会让头宽忽宽忽窄，正面实测把额头当成了脖子，
    结果整张脸留在画里；比例法对同一批生成图更可预测，需要微调时用 CLI 覆盖。
    """
    rows = np.where(mask.sum(axis=1) > 2)[0]
    if len(rows) == 0:
        return head_top
    height = int(rows.max()) - int(rows.min()) + 1
    return int(rows.min()) + round(height * fraction)


def main() -> None:
    src, out_dir = sys.argv[1], sys.argv[2]
    fraction = float(sys.argv[3]) if len(sys.argv) > 3 else 0.135
    panels = {
        'front': (536, 1021),
        'side': (1112, 1443),
        'back': (1543, 2000),
    }
    im = Image.open(src).convert('RGB')
    a = np.asarray(im).astype(np.int16)
    lum = a.mean(axis=2)
    for name, (x0, x1) in panels.items():
        band = figure_mask(lum[:, x0:x1 + 1])
        rows = np.where(band.sum(axis=1) > 2)[0]
        # 只保留贯通到底的人体（排除零散的金色碎饰）
        top, bottom = int(rows.min()), int(rows.max())
        neck = find_neck(band, top, fraction)
        crop = im.crop((x0, neck, x1 + 1, bottom + 1))
        crop.save(f'{out_dir}/body-{name}.png')
        print(f'{name}: 面板 x {x0}-{x1} 人物 y {top}-{bottom} (高 {bottom - top + 1}) '
              f'-> 脖线 y={neck}（切掉头颈 {neck - top}px），体块 {crop.width}x{crop.height}')


if __name__ == '__main__':
    main()
