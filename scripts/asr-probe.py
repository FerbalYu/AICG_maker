"""用 ASR 判断打斗段的"人声事件"：谁的掛け声出现了、落在哪一秒、哪里是静默。

打斗片里的停顿不只在画面上——挨打的人不出声、拳头没音效，听感同样是停的。
脚本对音轨做强制日文转写，并丢掉幻觉段（压缩比/置信度不达标的整段丢弃）。

用法：python scripts/asr-probe.py <video> [<video> ...]
模型可用环境变量 ASR_MODEL 覆盖（默认 large-v3）。
"""
import os
import subprocess
import sys
import tempfile
import wave

from faster_whisper import WhisperModel

YELLS = ("うわ", "ぐは", "ぐぅ", "はっ", "あっ", "うっ", "がは", "うぐ", "げほ", "うお")
# 给模型一个先验：这段音轨里应该有打斗掛け声，而不是旁白。缺失时它会编造新闻式句子。
PROMPT = "深夜の路地裏での素手の喧嘩。掛け声「うわっ」「ぐはっ」、拳が顔に当たる鈍い音。"


def audio(path):
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    tmp.close()
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", path,
         "-vn", "-ac", "1", "-ar", "16000", tmp.name],
        check=True,
    )
    with wave.open(tmp.name, "rb") as handle:
        seconds = handle.getnframes() / handle.getframerate()
    return tmp.name, seconds


def transcribe(model, wav):
    segments, _ = model.transcribe(
        wav,
        language="ja",
        beam_size=5,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 300},
        condition_on_previous_text=False,
        temperature=0.0,
        initial_prompt=PROMPT,
        no_speech_threshold=0.6,
        log_prob_threshold=-1.0,
        compression_ratio_threshold=2.4,
    )
    kept = []
    for s in segments:
        # 幻觉的典型特征：压缩比异常高，或整段平均置信度极低。
        if s.compression_ratio > 2.4 or s.avg_logprob < -1.0:
            continue
        kept.append((s.start, s.end, s.text.strip()))
    return kept


def report(model, path):
    wav, seconds = audio(path)
    rows = transcribe(model, wav)
    print(f"\n=== {os.path.basename(path)}  ({seconds:.1f}s)")
    if not rows:
        print("  没有一段通过幻觉过滤 —— 这条音轨基本没有人声")
    for start, end, text in rows:
        print(f"  {start:5.2f}-{end:5.2f}  {text}")
    joined = " ".join(t for _, _, t in rows)
    hits = {y: joined.count(y) for y in YELLS if joined.count(y)}
    voiced = sum(e - s for s, e, _ in rows)
    gaps = [(rows[i + 1][0] - rows[i][1]) for i in range(len(rows) - 1)]
    head_gap = rows[0][0] if rows else seconds
    tail_gap = seconds - rows[-1][1] if rows else seconds
    print(f"  人声段 {len(rows)} · 覆盖 {voiced:.2f}s / {seconds:.2f}s · 命中 {hits or '无'}")
    print(f"  开头静默 {head_gap:.2f}s · 结尾静默 {tail_gap:.2f}s · 段间最大间隔 {max(gaps) if gaps else 0:.2f}s")


def main(paths):
    model = WhisperModel(os.environ.get("ASR_MODEL", "large-v3"), device="cpu", compute_type="int8")
    for path in paths:
        report(model, path)


if __name__ == "__main__":
    main(sys.argv[1:])
