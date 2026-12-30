import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GOANYAI_VIDEO_REFERENCE_LIMITS,
  assertGoAnyAiVideoReference,
} from '../server/goanyai-video.js';
import { AppError } from '../server/errors.js';
import type { VideoProbe } from '../server/video-observation.js';

/**
 * GoAnyAI `video_url` 的限制表（模型广场 → 调用示例 → 参数说明，2026-10-28 抓取）：
 * MP4/MOV、H.264/HEVC、AAC/MP3、单文件 ≤50MB、单段 [2,15]s、宽高 [256,5760]、
 * 宽高比 [0.4,2.5]、帧率 [23.976,60]。
 */
function probe(overrides: Partial<VideoProbe> = {}): VideoProbe {
  return {
    durationSeconds: 6,
    width: 1280,
    height: 720,
    fps: 24,
    videoCodec: 'h264',
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
    sizeBytes: 8 * 1024 ** 2,
    hasAudio: true,
    audioCodec: 'aac',
    audioChannels: 2,
    ...overrides,
  };
}

test('goanyai reference video accepts a compliant file', () => {
  assert.doesNotThrow(() => assertGoAnyAiVideoReference(probe()));
  // 边界值：2 秒 / 15 秒、256px、23.976fps、2.5 宽高比。
  assert.doesNotThrow(() =>
    assertGoAnyAiVideoReference(probe({ durationSeconds: 2, fps: 23.976 })),
  );
  assert.doesNotThrow(() =>
    assertGoAnyAiVideoReference(probe({ durationSeconds: 15, width: 256, height: 256 })),
  );
  assert.doesNotThrow(() =>
    assertGoAnyAiVideoReference(probe({ width: 1440, height: 576, fps: 60 })),
  );
  // 没有音轨也算合法。
  assert.doesNotThrow(() =>
    assertGoAnyAiVideoReference(probe({ hasAudio: false, audioCodec: null })),
  );
});

test('goanyai reference video rejects every documented violation', () => {
  const cases: Array<[Partial<VideoProbe>, string]> = [
    [{ container: 'matroska,webm' }, 'GOANYAI_VIDEO_CONTAINER_UNSUPPORTED'],
    [{ videoCodec: 'vp9' }, 'GOANYAI_VIDEO_CODEC_UNSUPPORTED'],
    [{ audioCodec: 'opus' }, 'GOANYAI_AUDIO_CODEC_UNSUPPORTED'],
    [{ durationSeconds: 1.5 }, 'GOANYAI_VIDEO_DURATION_UNSUPPORTED'],
    [{ durationSeconds: 16 }, 'GOANYAI_VIDEO_DURATION_UNSUPPORTED'],
    [{ width: 128, height: 72 }, 'GOANYAI_VIDEO_DIMENSION_UNSUPPORTED'],
    [{ width: 8000, height: 4500 }, 'GOANYAI_VIDEO_DIMENSION_UNSUPPORTED'],
    [{ width: 2400, height: 400 }, 'GOANYAI_VIDEO_ASPECT_UNSUPPORTED'],
    [{ width: 300, height: 1000 }, 'GOANYAI_VIDEO_ASPECT_UNSUPPORTED'],
  ];
  for (const [override, code] of cases) {
    assert.throws(
      () => assertGoAnyAiVideoReference(probe(override)),
      (error: unknown) => error instanceof AppError && error.code === code,
      `期望 ${code}`,
    );
  }
});

test('goanyai reference video rejects frames below 23.976 fps and oversized files', () => {
  assert.throws(
    () => assertGoAnyAiVideoReference(probe({ fps: 20 })),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_VIDEO_FPS_UNSUPPORTED',
  );
  assert.throws(
    () =>
      assertGoAnyAiVideoReference(
        probe({ sizeBytes: GOANYAI_VIDEO_REFERENCE_LIMITS.maxBytes + 1 }),
      ),
    (error: unknown) => error instanceof AppError && error.code === 'GOANYAI_VIDEO_TOO_LARGE',
  );
});
