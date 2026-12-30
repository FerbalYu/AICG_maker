/**
 * 本地关键帧导出的纯函数：时间码、文件名与无压缩 ZIP（PNG 已经是压缩格式）。
 * 不依赖 DOM / Node，浏览器与测试共用。
 */

export interface StoreZipEntry {
  name: string;
  data: Uint8Array;
}

const encoder = new TextEncoder();
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function formatKeyframeTimecode(seconds: number, milliseconds = true): string {
  const totalMs = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const minutes = Math.floor(totalMs / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  const base = `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  return milliseconds ? `${base}.${String(ms).padStart(3, '0')}` : base;
}

export function keyframeFileName(index: number, seconds: number): string {
  const totalMs = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * 1000));
  const minutes = Math.floor(totalMs / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(index).padStart(2, '0')}_${String(minutes).padStart(2, '0')}-${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}.png`;
}

export function keyframeZipName(sourceName: string): string {
  const printable = Array.from(sourceName)
    .map((character) => (character.charCodeAt(0) < 32 ? '-' : character))
    .join('');
  const base = printable
    .replace(/\.[^./\\]+$/, '')
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 80);
  return base ? `${base}-keyframes.zip` : 'keyframes.zip';
}

function writeU16(target: Uint8Array, offset: number, value: number) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32(target: Uint8Array, offset: number, value: number) {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function dosDateTime(date: Date) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | (Math.floor(date.getSeconds() / 2) & 31),
    day: (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31),
  };
}

/** 生成 store 模式 ZIP：本地文件头 + 中央目录 + EOCD，带 UTF-8 文件名标记。 */
export function buildStoreZip(entries: StoreZipEntry[], date = new Date()): Uint8Array<ArrayBuffer> {
  if (entries.length > 0xffff) throw new Error('ZIP 条目过多');
  const stamp = dosDateTime(date);
  const chunks: Uint8Array[] = [];
  const central: { name: Uint8Array; crc: number; size: number; localOffset: number }[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    if (offset > 0xffffffff) throw new Error('ZIP 体积过大');
    const local = new Uint8Array(30 + name.length + data.length);
    writeU32(local, 0, 0x04034b50);
    writeU16(local, 4, 20);
    writeU16(local, 6, 0x0800);
    writeU16(local, 8, 0);
    writeU16(local, 10, stamp.time);
    writeU16(local, 12, stamp.day);
    writeU32(local, 14, crc);
    writeU32(local, 18, data.length);
    writeU32(local, 22, data.length);
    writeU16(local, 26, name.length);
    writeU16(local, 28, 0);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    chunks.push(local);
    central.push({ name, crc, size: data.length, localOffset: offset });
    offset += local.length;
  }

  const centralOffset = offset;
  for (const item of central) {
    const header = new Uint8Array(46 + item.name.length);
    writeU32(header, 0, 0x02014b50);
    writeU16(header, 4, 20);
    writeU16(header, 6, 20);
    writeU16(header, 8, 0x0800);
    writeU16(header, 10, 0);
    writeU16(header, 12, stamp.time);
    writeU16(header, 14, stamp.day);
    writeU32(header, 16, item.crc);
    writeU32(header, 20, item.size);
    writeU32(header, 24, item.size);
    writeU16(header, 28, item.name.length);
    writeU16(header, 30, 0);
    writeU16(header, 32, 0);
    writeU16(header, 34, 0);
    writeU16(header, 36, 0);
    writeU32(header, 38, 0);
    writeU32(header, 42, item.localOffset);
    header.set(item.name, 46);
    chunks.push(header);
    offset += header.length;
  }
  if (offset > 0xffffffff) throw new Error('ZIP 体积过大');
  const centralSize = offset - centralOffset;
  const end = new Uint8Array(22);
  writeU32(end, 0, 0x06054b50);
  writeU16(end, 4, 0);
  writeU16(end, 6, 0);
  writeU16(end, 8, central.length);
  writeU16(end, 10, central.length);
  writeU32(end, 12, centralSize);
  writeU32(end, 16, centralOffset);
  writeU16(end, 20, 0);
  chunks.push(end);
  offset += end.length;

  const result = new Uint8Array(offset);
  let cursor = 0;
  for (const chunk of chunks) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result;
}
