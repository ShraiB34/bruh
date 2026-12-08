import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

/** Размер JPEG/PNG без внешних зависимостей. */
export function imageSize(file) {
  const buf = fs.readFileSync(file);
  if (buf.length > 24 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off++; continue; }
      const marker = buf[off + 1];
      const len = buf.readUInt16BE(off + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
      }
      off += 2 + len;
    }
  }
  return null;
}

/** Размер видео из MP4/MOV: ищем tkhd и читаем width/height (16.16 fixed point). */
export function videoSize(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const chunk = 16 * 1024 * 1024;
    for (let pos = 0; pos < size; pos += chunk) {
      const len = Math.min(chunk, size - pos);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, pos);
      const idx = buf.indexOf('tkhd');
      if (idx !== -1 && idx + 4 + 80 <= buf.length) {
        // tkhd: 4 байта type, 1 version, 3 flags, затем поля; width/height — последние 8 байт блока
        const version = buf[idx + 4];
        const base = idx + 4;
        const wOff = version === 1 ? base + 88 : base + 76;
        if (wOff + 8 <= buf.length) {
          const width = Math.round(buf.readUInt32BE(wOff) / 65536);
          const height = Math.round(buf.readUInt32BE(wOff + 4) / 65536);
          if (width > 0 && height > 0 && width < 20000 && height < 20000) return { width, height };
        }
      }
    }
  } catch {
    /* ignore */
  } finally {
    if (fd) fs.closeSync(fd);
  }
  return null;
}

/**
 * Есть ли в ролике настоящий звук.
 * У части загруженных видео дорожка формально есть, но содержит тишину (−91 дБ):
 * если считать её «озвучкой», карточка будет молчать без предупреждения.
 * Пиковую амплитуду меряем ffmpeg'ом; если его нет — считаем, что звук есть.
 */
export function hasAudibleTrack(file) {
  let ffmpeg = null;
  try {
    ffmpeg = createRequire(import.meta.url)('@ffmpeg-installer/ffmpeg').path;
  } catch {
    try {
      ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
    } catch {
      return true; // нечем проверить — не трогаем звук
    }
  }
  try {
    // этот билд ffmpeg печатает volumedetect в stdout, поэтому склеиваем потоки
    const out = execFileSync('/bin/sh', [
      '-c',
      `"${ffmpeg}" -hide_banner -v info -i "${file}" -map 0:a:0? -af volumedetect -f null - 2>&1`,
    ], { encoding: 'utf8' });
    const max = parseMaxVolume(out);
    if (!Number.isFinite(max)) return false; // звуковой дорожки нет вовсе
    return max > -50; // −91 дБ — это цифровая тишина
  } catch (err) {
    const out = String(err.stdout || '') + String(err.stderr || '');
    const max = parseMaxVolume(out);
    return Number.isFinite(max) ? max > -50 : false;
  }
}

function parseMaxVolume(text) {
  const m = String(text).match(/max_volume:\s*(-?\d+\.?\d*)\s*dB/);
  return m ? Number(m[1]) : -Infinity;
}
