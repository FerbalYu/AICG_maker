"""按"击中声"判断打斗节奏：数低频冲击的起音点，量它们之间的空隙。

原理：拳打到脸/身体、人被摔到地上，都是 50-300Hz 的宽带低频冲击，能量在几十毫秒内
陡起陡落。喊声和背景噪音主要落在中频且持续更久，所以先限带再做起音检测。

输出：冲击点时间、每秒冲击数、空隙分布、超过阈值的长空隙落点——长空隙就是听感停顿。

用法：python scripts/impact-probe.py <video> [<video> ...]
"""
import subprocess
import sys

import numpy as np
from scipy.signal import butter, sosfiltfilt

SR = 16000
HOP = 0.01  # 10ms
# 低于这个时长的相邻冲击算同一记（多路径回声）。
MERGE = 0.09
# 超过这个空隙就是听感断档。
GAP = 0.40


def load(path):
    raw = subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", path,
         "-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def band(a, low, high):
    sos = butter(4, [low, high], btype="bandpass", fs=SR, output="sos")
    return sosfiltfilt(sos, a)


def onsets(path):
    a = band(load(path), 50, 300)
    win = int(SR * HOP)
    frames = len(a) // win
    env = np.array([np.sqrt((a[i * win:(i + 1) * win] ** 2).mean()) for i in range(frames)])
    db = 20 * np.log10(np.maximum(env, 1e-7))
    # 起音强度：本帧比前 3 帧均值抬升多少 dB，再要求绝对电平高于本片底噪。
    rise = db - np.convolve(db, np.ones(4) / 4, mode="same")
    floor = np.percentile(db, 40)
    thresh = max(np.median(rise) + 4.0, 3.0)
    picks = []
    for i in range(2, frames - 1):
        if rise[i] >= thresh and db[i] > floor + 8 and rise[i] >= rise[i - 1] and rise[i] >= rise[i + 1]:
            t = i * HOP
            if picks and t - picks[-1] < MERGE:
                continue
            picks.append(t)
    return picks, db


def report(path):
    picks, db = onsets(path)
    total = len(db) * HOP
    gaps = [round(picks[i + 1] - picks[i], 3) for i in range(len(picks) - 1)]
    long_gaps = [
        (round(picks[i], 2), round(picks[i + 1], 2), gaps[i])
        for i in range(len(gaps)) if gaps[i] > GAP
    ]
    print(f"\n=== {path.split(chr(92))[-1]}  ({total:.2f}s)")
    print(f"  冲击点 {len(picks)} 个 → {len(picks) / total:.2f} 个/秒")
    print("  时间轴: " + " ".join(f"{p:.2f}" for p in picks))
    if gaps:
        arr = np.array(gaps)
        print(f"  空隙 中位 {np.median(arr):.2f}s · 最长 {arr.max():.2f}s · "
              f">={GAP}s 的空隙 {len(long_gaps)} 处，合计 {sum(g[2] for g in long_gaps):.2f}s")
        print("  最长的五处: " + ", ".join(f"{a}→{b}({g:.2f})" for a, b, g in
                                          sorted(long_gaps, key=lambda x: -x[2])[:5]))
        tail = total - picks[-1] if picks else total
        print(f"  首击 {picks[0]:.2f}s · 末击 {picks[-1]:.2f}s · 尾段无声 {tail:.2f}s")


if __name__ == "__main__":
    for arg in sys.argv[1:]:
        report(arg)
