"""MV 制作的本地 ASR 常驻进程。

模型只加载一次，之后每条 JSON 请求转写一个音频文件。

协议（stdin / stdout 逐行 JSON）：
  请求 {"id": 1, "path": "C:/.../master.wav", "language": "en"}
  就绪 {"type": "ready", "model": "small"}
  结果 {"id": 1, "ok": true, "duration": 219.05, "lines": [...], "words": [...]}
  失败 {"id": 1, "ok": false, "error": "..."}

关键点：vad_filter 必须关掉。Silero VAD 在人声被伴奏盖住的歌曲上会把整段
人声当成噪声滤掉——实测 219 秒的母带在 vad_filter=True 时只出 1 个词，
关掉之后是 357 个词。
"""

import json
import os
import sys
import traceback

MODEL_NAME = os.environ.get("MV_ASR_MODEL", "small")
DEVICE = os.environ.get("MV_ASR_DEVICE", "cuda")
COMPUTE_TYPE = os.environ.get("MV_ASR_COMPUTE", "float16")


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def transcribe(model, path: str, language: str | None):
    segments, info = model.transcribe(
        path,
        # The language is given, not detected: with auto-detection the decoder
        # silently dropped a whole chorus in the test song (44 lines instead of
        # 48), and a missing chorus is a missing timeline.
        language=language or "en",
        word_timestamps=True,
        vad_filter=False,
        # Music can receive a high no-speech score even with vocals; do not
        # discard the decoded chorus using the speech-only default threshold.
        no_speech_threshold=None,
        condition_on_previous_text=False,
        beam_size=5,
    )
    lines = []
    words = []
    for segment in segments:
        text = (segment.text or "").strip()
        if text:
            lines.append(
                {
                    "text": text,
                    "start": round(float(segment.start), 3),
                    "end": round(float(segment.end), 3),
                }
            )
        for word in segment.words or []:
            token = (word.word or "").strip()
            if not token:
                continue
            words.append(
                {
                    "text": token,
                    "start": round(float(word.start), 3),
                    "end": round(float(word.end), 3),
                    "probability": round(float(word.probability), 3),
                }
            )
    return {
        "ok": True,
        "duration": round(float(info.duration), 3),
        "lines": lines,
        "words": words,
    }


def main() -> int:
    try:
        from faster_whisper import WhisperModel
    except Exception as error:  # noqa: BLE001
        log(f"faster-whisper 不可用：{error}")
        print(
            json.dumps({"type": "fatal", "error": f"faster-whisper 不可用：{error}"}),
            flush=True,
        )
        return 2

    try:
        model = WhisperModel(MODEL_NAME, device=DEVICE, compute_type=COMPUTE_TYPE)
    except Exception as error:  # noqa: BLE001
        message = f"模型 {MODEL_NAME} 加载失败：{error}"
        log(message)
        print(json.dumps({"type": "fatal", "error": message}), flush=True)
        return 3

    print(json.dumps({"type": "ready", "model": MODEL_NAME}), flush=True)

    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        try:
            request = json.loads(raw)
        except Exception as error:  # noqa: BLE001
            log(f"请求不是合法 JSON：{error}")
            continue
        request_id = request.get("id")
        try:
            result = transcribe(model, request["path"], request.get("language"))
            result["id"] = request_id
            print(json.dumps(result, ensure_ascii=False), flush=True)
        except Exception as error:  # noqa: BLE001
            log(traceback.format_exc())
            print(
                json.dumps({"id": request_id, "ok": False, "error": str(error)}, ensure_ascii=False),
                flush=True,
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
