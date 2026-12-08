#!/usr/bin/env node
// Сборка озвучки карточки: берёт фразы media/voice/<id>/seg-N.mp3 и накладывает
// их на видео по таймингам из media/voice/<id>/cues.json.
//
//  node tools/voice-over.mjs yakobi            — собрать media/video/yakobi-vo.mp4
//  node tools/voice-over.mjs yakobi --replace  — заменить media/video/yakobi.mp4
//  node tools/voice-over.mjs yakobi --auto     — расставить фразы подряд, темп подобрать самому
//
// Каждая фраза превращается в блок ровно нужной длины (речь + тишина до следующей),
// затем блоки склеиваются. Так не бывает наложений, и не важны возможности старого ffmpeg.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ROOT, exists } from './lib.mjs';

const require = createRequire(import.meta.url);
const ffmpeg = (() => {
  try {
    return require('@ffmpeg-installer/ffmpeg').path;
  } catch {
    return 'ffmpeg';
  }
})();

const id = process.argv[2];
const replace = process.argv.includes('--replace');
const auto = process.argv.includes('--auto');
if (!id) {
  console.error('Укажите id карточки: node tools/voice-over.mjs yakobi');
  process.exit(1);
}

const dir = path.join(ROOT, 'media/voice', id);
const cuesFile = path.join(dir, 'cues.json');
const video = path.join(ROOT, 'media/video', `${id}.mp4`);
const out = path.join(ROOT, 'media/video', `${id}-vo.mp4`);

for (const [f, label] of [
  [cuesFile, 'файл таймингов cues.json'],
  [video, 'видео'],
]) {
  if (!exists(f)) {
    console.error(`Нет файла: ${label} (${path.relative(ROOT, f)})`);
    process.exit(1);
  }
}

const cfg = JSON.parse(fs.readFileSync(cuesFile, 'utf8'));

function parseDur(text) {
  const m = text.match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
}
function probe(file) {
  try {
    return parseDur(execFileSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (err) {
    return parseDur(String(err.stderr || ''));
  }
}

const videoDur = probe(video);
const gap = cfg.gap ?? 0.35;
const items = cfg.cues.map((c) => {
  const file = path.join(dir, c.seg);
  if (!exists(file)) {
    console.error(`Нет файла фразы: ${c.seg}`);
    process.exit(1);
  }
  return { ...c, file, dur: probe(file) };
});

let speed = cfg.speed || 1;

if (auto) {
  const speech = items.reduce((s, it) => s + it.dur, 0);
  const gaps = gap * (items.length - 1) + 0.3;
  speed = (speech + gaps) / (videoDur - 0.6);
  // слишком быстрая речь звучит неестественно — ограничиваем
  if (speed < 1) speed = 1;
  let t = 0.3;
  for (const it of items) {
    it.at = +t.toFixed(2);
    t += it.dur / speed + gap;
  }
  console.log(`  темп подобран автоматически: ×${speed.toFixed(3)}`);
}

let problems = 0;
items.forEach((it, i) => {
  const dur = Math.max(0.3, it.dur / speed - (cfg.trimTail ?? 0) - Math.max(0, cfg.padBefore ?? 0.06));
  const next = items[i + 1]?.at ?? videoDur;
  const window = next - it.at;
  const over = dur > window;
  if (over) problems += 1;
  console.log(`  ${it.seg}  ${it.at.toFixed(1)}s + ${dur.toFixed(1)}s (до следующей ${window.toFixed(1)}s)${over ? '  ⚠ не влезает' : ''}`);
});
if (problems) console.log(`  ⚠ фраз с наложением: ${problems} — увеличьте speed или сдвиньте тайминги`);
if (items[items.length - 1].at + items[items.length - 1].dur / speed > videoDur) {
  console.log('  ⚠ последняя фраза выходит за конец видео — она будет обрезана');
}

// Блок на каждую фразу: речь (с темпом) + тишина, всего ровно до начала следующей.
// Важно: в ffmpeg 2018 года apad умеет только pad_len/whole_len В СЭМПЛАХ (не pad_dur),
// поэтому длину тишины считаем в сэмплах сами.
// Ещё важнее: синтез добавляет ~0.3-0.5 с тишины в конце каждой фразы — её срезаем,
// иначе речь «съедает» короткие слайды и приходится ускорять сильнее нужного.
const SR = 44100;
const parts = [];
const seqLabels = [];
items.forEach((it, i) => {
  const pad = Math.max(0, (cfg.padBefore ?? 0.06));
  const trimmed = it.dur / speed - (cfg.trimTail ?? 0) - pad;
  const speech = Math.max(0.3, trimmed);
  const nextAt = items[i + 1]?.at ?? videoDur;
  const blockLen = Math.max(speech + 0.1, nextAt - it.at);
  const silenceSamples = Math.max(0, Math.ceil((blockLen - speech) * SR));
  parts.push(
    `[${i + 1}:a]atempo=${speed.toFixed(4)},aresample=${SR},aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono,` +
      `atrim=start=${pad}:end=${(pad + speech).toFixed(3)},asetpts=N/SR/TB,` +
      `apad=pad_len=${silenceSamples},atrim=0:${blockLen.toFixed(3)}[s${i}]`,
  );
  seqLabels.push(`[s${i}]`);
});

// тишина до первой фразы
const inputs = ['-i', video];
items.forEach((it) => inputs.push('-i', it.file));
let seq = seqLabels.join('');
const firstAt = items[0].at;

if (firstAt > 0.05) {
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `anullsrc=r=${SR}:cl=mono`,
    '-t', firstAt.toFixed(3),
    '-c:a', 'pcm_s16le',
    path.join(dir, '.lead.wav'),
  ]);
  inputs.push('-i', path.join(dir, '.lead.wav'));
  const leadIdx = items.length + 1;
  seq = `[${leadIdx}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=mono[l0];` + parts.join(';') + `;[l0]${seqLabels.join('')}concat=n=${seqLabels.length + 1}:v=0:a=1[aout]`;
} else {
  seq = parts.join(';') + `;${seqLabels.join('')}concat=n=${seqLabels.length}:v=0:a=1[aout]`;
}
const label = seq.includes('[aout]') ? '[aout]' : '[voice]';
const filter = seq.includes('[aout]') ? seq : `${seq};${seqLabels.join('')}concat=n=${seqLabels.length}:v=0:a=1[aout]`;

console.log('  собираю…');
try {
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-loglevel', 'error',
      ...inputs,
      '-filter_complex', filter,
      '-map', '0:v',
      '-map', label,
      '-c:v', 'copy',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-ar', '44100',
      '-t', videoDur.toFixed(3),
      '-movflags', '+faststart',
      out,
    ],
    { stdio: 'inherit' },
  );
} finally {
  const lead = path.join(dir, '.lead.wav');
  if (exists(lead)) fs.unlinkSync(lead);
}

const size = (fs.statSync(out).size / 1024 / 1024).toFixed(1);
console.log(`\n✅ ${path.relative(ROOT, out)} — ${probe(out).toFixed(1)} с, ${size} МБ`);

if (replace) {
  fs.copyFileSync(out, video);
  fs.unlinkSync(out);
  console.log(`   заменено: media/video/${id}.mp4`);
}
