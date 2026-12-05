#!/usr/bin/env node
// Сжатие видео под мобильный веб: MP4/H.264 + faststart, чтобы играло в Safari.
//   npm run optimize -- media/video         — обработать все ролики в папке
//   npm run optimize -- media/video/a.mp4   — один файл (создаст a.opt.mp4)
//   npm run optimize -- media/video --crf 30 --max-width 1080
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, humanSize } from './lib.mjs';

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith('--')) || 'media/video';
const num = (flag, fallback) => {
  const i = args.indexOf(`--${flag}`);
  return i >= 0 && args[i + 1] ? parseFloat(args[i + 1]) : fallback;
};

const CRF = num('crf', 28);
const MAX_WIDTH = num('max-width', 1080);
const AUDIO_KBPS = num('audio', 96);
const REPLACE = args.includes('--inplace');
const LIMIT_MB = num('limit', 25);

let ffmpeg;
try {
  ffmpeg = (await import('@ffmpeg-installer/ffmpeg')).default.path;
} catch {
  console.error('\n✖ Нет ffmpeg. Установите: npm install @ffmpeg-installer/ffmpeg\n   (или системный ffmpeg и запустите с --ffmpeg /usr/bin/ffmpeg)\n');
  process.exit(1);
}
const i2 = args.indexOf('--ffmpeg');
if (i2 >= 0 && args[i2 + 1]) ffmpeg = args[i2 + 1];

const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv)$/i;

function collect(p) {
  const abs = path.isAbsolute(p) ? p : path.join(ROOT, p);
  if (!fs.existsSync(abs)) {
    console.error(`✖ нет такого пути: ${p}`);
    process.exit(1);
  }
  if (fs.statSync(abs).isDirectory()) {
    return fs
      .readdirSync(abs)
      .filter((f) => VIDEO_EXT.test(f))
      .map((f) => path.join(abs, f));
  }
  return [abs];
}

function probe(file) {
  try {
    const out = execFileSync(ffmpeg, ['-i', file], { stdio: ['ignore', 'ignore', 'pipe'] });
    return out.toString();
  } catch (err) {
    return String(err.stderr || '');
  }
}

function duration(file) {
  const text = probe(file);
  const m = text.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
  if (!m) return null;
  return parseInt(m[1], 10) * 3600 + parseInt(m[2], 10) * 60 + parseFloat(m[3]);
}

const files = collect(target);
if (!files.length) {
  console.log('Видео не найдено.');
  process.exit(0);
}

let saved = 0;
for (const file of files) {
  const stat = fs.statSync(file);
  const before = stat.size;
  const out = REPLACE ? file.replace(/\.(\w+)$/, '.tmp.mp4') : file.replace(/(\.[^.]+)$/, '.opt.mp4');
  const scale = `scale='min(${MAX_WIDTH},iw)':-2`;

  console.log(`\n🎬 ${path.relative(ROOT, file)} (${humanSize(before)})`);
  const started = Date.now();
  try {
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-i', file,
        '-vf', scale,
        '-c:v', 'libx264',
        '-crf', String(CRF),
        '-preset', 'medium',
        '-profile:v', 'high',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        '-c:a', 'aac',
        '-b:a', `${AUDIO_KBPS}k`,
        '-ac', '2',
        out,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
  } catch (err) {
    console.error(`   ✖ не удалось сжать: ${String(err.stderr || err.message).split('\n').slice(-3).join(' ')}`);
    continue;
  }

  const after = fs.statSync(out).size;
  const dur = duration(out);
  const kbps = dur ? Math.round(((after * 8) / dur) / 1000) : null;
  console.log(`   → ${path.relative(ROOT, out)} · ${humanSize(after)}${dur ? ` · ${dur.toFixed(1)} с · ${kbps} кбит/с` : ''}`);
  console.log(`   сохранено ${(((before - after) / before) * 100).toFixed(0)}% · ${((Date.now() - started) / 1000).toFixed(1)} с`);

  if (after > LIMIT_MB * 1024 * 1024) {
    console.log(`   ⚠ всё ещё больше ${LIMIT_MB} МБ — запустите с --crf ${CRF + 3} или --max-width 720`);
  }
  saved += before - after;

  if (REPLACE) {
    fs.renameSync(out, file);
    console.log('   ✔ заменён оригинал');
  }
}

console.log(`\nИтого сэкономлено: ${humanSize(Math.max(0, saved))}`);
if (!REPLACE) console.log('Проверьте .opt.mp4 и переименуйте в исходное имя (или запустите с --inplace).\n');
