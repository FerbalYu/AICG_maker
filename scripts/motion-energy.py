"""按时间测运动能量：每 0.5 秒的平均帧间差、静段占比。

用来把"停顿"变成数字：同一段时长里，动作是连续的还是"一阵一阵还夹着不动"。
用法：python scripts/motion-energy.py <video> [<video> ...]
"""
import subprocess
import sys

import numpy as np

W, H, FPS = 96, 54, 20


def frames(path):
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", path,
        "-vf", f"scale={W}:{H},format=gray",
        "-r", str(FPS), "-f", "rawvideo", "-",
    ]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    step = W * H
    return np.frombuffer(raw[: len(raw) // step * step], dtype=np.uint8).reshape(-1, H, W)


def report(path):
    data = frames(path).astype(np.int16)
    if len(data) < 2:
        print(f"{path}: 帧数不足")
        return
    diff = np.abs(np.diff(data, axis=0)).mean(axis=(1, 2))  # 每帧平均像素变化
    seconds = len(diff) / FPS
    buckets = []
    size = int(FPS * 0.5)
    for start in range(0, len(diff) - size + 1, size):
        buckets.append(float(diff[start:start + size].mean()))
    quiet = float((diff < 1.0).mean())  # 几乎不动的帧占比
    print(f"\n{path}")
    print(f"  时长 {seconds:.2f}s · 平均运动 {diff.mean():.2f} · 峰值 {diff.max():.2f} · 谷值 {diff.min():.2f}")
    print(f"  几乎静止的帧 {quiet * 100:.1f}%  ·  每 0.5s 段: " + " ".join(f"{b:.1f}" for b in buckets))
    # 0.5 秒段之间的落差（动作有没有断档）
    if len(buckets) > 2:
        print(f"  段落间落差: 最低 {min(buckets):.1f} / 中位 {float(np.median(buckets)):.1f} / 最高 {max(buckets):.1f}")


for arg in sys.argv[1:]:
    report(arg)
