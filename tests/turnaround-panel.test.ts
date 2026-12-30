import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findSeam, headBandTop, rowSpread } from '../server/turnaround-panel.js';

const exec = promisify(execFile);
const ffmpeg = () => process.env.FFMPEG_PATH?.trim() || 'ffmpeg';

async function ffmpegReady() {
  try {
    await exec(ffmpeg(), ['-version'], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

test('分界检测锁定 35%–70% 之间的灰色窄缝，头顶留白和地面不参与', () => {
  const spread = new Float64Array(1344).fill(38);
  for (let row = 672; row <= 706; row += 1) spread[row] = 3;
  // 头顶上方也有大片平静区域，不能选中它。
  for (let row = 0; row <= 40; row += 1) spread[row] = 1;
  assert.equal(findSeam(spread), 689);
  const merged = new Float64Array(1344).fill(38);
  assert.equal(findSeam(merged), null, '两段粘在一起时不能瞎猜分界');
});

test('下段起点只挪到灰缝之后，找不到分界才退回底部 45%', () => {
  // 灰缝 689 + 5 行避让，不缩放。
  assert.equal(headBandTop(1344, 689), 694);
  assert.equal(headBandTop(1344, null), 739);
});

test('真实 ffmpeg：行数据能定位合成图的灰缝，纯色画面不报假分界', { timeout: 60_000 }, async t => {
  if (!(await ffmpegReady())) return t.skip('ffmpeg is not installed');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'panel-'));
  try {
    const source = path.join(dir, 'frame.png');
    // 上段测试图、下段放大测试图，中间一条纯灰窄缝，模拟拼版帧。
    await exec(ffmpeg(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x300:rate=1', '-f', 'lavfi', '-i', 'color=gray:size=320x40:rate=1',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x220:rate=1',
      '-filter_complex', '[0:v][1:v][2:v]vstack=inputs=3[out]', '-map', '[out]', '-frames:v', '1', source], { timeout: 30_000 });
    const seam = findSeam(await rowSpread(source, 560, { ffmpeg: ffmpeg(), workdir: dir }));
    assert.ok(seam !== null && seam > 295 && seam < 345, `分界应在灰缝内，实际 ${seam}`);
    assert.equal(headBandTop(560, seam), Math.min(558, seam! + 2));

    const flat = path.join(dir, 'flat.png');
    await exec(ffmpeg(), ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=gray:size=320x560', '-frames:v', '1', flat], { timeout: 30_000 });
    assert.equal(findSeam(await rowSpread(flat, 560, { ffmpeg: ffmpeg(), workdir: dir })), null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
