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

const CRF_RAW = args.includes('--crf') ? num('crf', 28) : null;
const CRF = CRF_RAW ?? 28;
const PRESET = args.includes('--preset') ? args[args.indexOf('--preset') + 1] : 'medium';
const AUTO = args.includes('--auto') || CRF_RAW === null;
const FORCE_LADDER = args.includes('--force-ladder');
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
  // ограничиваем обе стороны, сохраняя пропорции; без force_divisible_by (нет в старых ffmpeg)
  const scaleH = Math.round((MAX_WIDTH * 1.7778) / 2) * 2;
  const scale = `scale=w='min(${MAX_WIDTH},iw)':h='min(${scaleH},ih)':force_original_aspect_ratio=decrease`;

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
        '-preset', PRESET,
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

  let finalSize = after;
  let finalOut = out;
  if ((AUTO || FORCE_LADDER) && after > LIMIT_MB * 1024 * 1024) {
    const ladder = [
      { crf: 30, width: 720 },
      { crf: 32, width: 720 },
      { crf: 34, width: 540 },
      { crf: 36, width: 540 },
      { crf: 34, width: 480 },
    ];
    for (const step of ladder) {
      const retry = out.replace(/\.opt\.mp4$/, `.ladder${step.crf}.mp4`);
      console.log(`   ↻ не влезло в ${LIMIT_MB} МБ — пробую ${step.width}p, crf ${step.crf}…`);
      try {
        execFileSync(
          ffmpeg,
          [
            '-y', '-i', file,
            '-vf', `scale=w='min(${step.width},iw)':h='min(${Math.round((step.width * 1.7778) / 2) * 2},ih)':force_original_aspect_ratio=decrease`,
            '-c:v', 'libx264', '-crf', String(step.crf), '-preset', PRESET,
            '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
            '-c:a', 'aac', '-b:a', '96k', '-ac', '2', retry,
          ],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        );
      } catch {
        continue;
      }
      const size = fs.statSync(retry).size;
      console.log(`     → ${humanSize(size)}`);
      if (size <= LIMIT_MB * 1024 * 1024) {
        if (finalOut !== out && fs.existsSync(finalOut)) fs.unlinkSync(finalOut);
        finalOut = retry;
        finalSize = size;
        break;
      }
      if (size < finalSize) {
        if (finalOut !== out && fs.existsSync(finalOut)) fs.unlinkSync(finalOut);
        finalOut = retry;
        finalSize = size;
      } else if (fs.existsSync(retry)) {
        fs.unlinkSync(retry);
      }
    }
  }

  if (finalSize > LIMIT_MB * 1024 * 1024) {
    console.log(`   ⚠ всё ещё больше ${LIMIT_MB} МБ — запустите с --crf ${CRF + 4} или --max-width 540`);
  }
  if (finalOut !== out) console.log(`   ✔ итог: ${path.relative(ROOT, finalOut)} · ${humanSize(finalSize)}`);
  saved += before - finalSize;

  if (REPLACE) {
    fs.renameSync(finalOut, file);
    console.log('   ✔ заменён оригинал');
  }
}

console.log(`\nИтого сэкономлено: ${humanSize(Math.max(0, saved))}`);
if (!REPLACE) console.log('Проверьте .opt.mp4 и переименуйте в исходное имя (или запустите с --inplace).\n');
