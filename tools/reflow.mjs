#!/usr/bin/env node
// reflow.mjs — пересборка ролика «экран подстраивается под речь».
//
// Прежний подход (voice-over.mjs) втискивал озвучку в готовые окна слайдов:
// приходилось ускорять и замедлять отдельные фразы, сокращать текст и
// подрезать слоги. Это звучит неестественно и всё равно расходится.
//
// Здесь наоборот: для каждого слайда известна его фраза, и слайд держится
// ровно столько, сколько эта фраза звучит. Текст субтитра печатается
// ровно за время произнесения — рассинхрона быть не может по построению.
//
// Использование: node tools/reflow.mjs <id> [--dry]
//
// flow.json рядом с озвучкой:
// {
//   "source": "media/video/morse.mp4",
//   "cues": [
//     { "start": 0,     "end": 6.6,   "audio": [] },
//     { "start": 6.6,   "end": 10.8,  "audio": ["m01.mp3"] },
//     { "start": 42.0,  "end": 51.8,  "audio": ["e10.mp3", "n12.mp3"] }
//   ]
// }
// start/end — границы слайда в ИСХОДНОМ видео.
// audio — файлы фраз в порядке произнесения (может быть несколько на слайд).

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ffmpeg = process.env.FFMPEG || '/home/user/bruh/node_modules/@ffmpeg-installer/linux-x64/ffmpeg';
const id = process.argv[2];
const dry = process.argv.includes('--dry');
if (!id) {
  console.error('Использование: node tools/reflow.mjs <id> [--dry]');
  process.exit(1);
}

const dir = path.join('media', 'voice', id);
const flowPath = path.join(dir, 'flow.json');
if (!fs.existsSync(flowPath)) {
  console.error(`Нет ${flowPath}`);
  process.exit(1);
}
const flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
const source = flow.source || path.join('media', 'video', `${id}.mp4`);
const PAD = flow.pad ?? 0.45; // воздух после последнего слова на слайде
const MIN = flow.min ?? 1.2; // слайд не короче этого

function probe(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = (r.stderr || '').match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}
function level(file, what) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '/dev/null'], {
    encoding: 'utf8',
  });
  const m = (r.stderr || '').match(new RegExp(`${what}: (-?[0-9.]+) dB`));
  return m ? Number(m[1]) : null;
}
// границы речи внутри файла: тишина в начале и в конце отрезается
function speechBounds(file, dur) {
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.06', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const err = r.stderr || '';
  const beginsAtZero = /silence_start: 0(\.0+)?\s/.test(err);
  const head = beginsAtZero ? Number(((err.match(/silence_end: ([0-9.]+)/) || [])[1] ?? 0)) : 0;
  const ends = [...err.matchAll(/silence_end: ([0-9.]+)/g)].map((m) => Number(m[1]));
  const lastEnd = ends.length ? ends[ends.length - 1] : dur;
  const tail = Math.max(0, dur - lastEnd);
  return { head, tail, speech: Math.max(0.2, dur - head - tail) };
}

const SR = 44100;
const segs = [];

flow.cues.forEach((cue, i) => {
  const parts = (cue.audio || []).map((name) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      console.error(`Нет файла фразы: ${name}`);
      process.exit(1);
    }
    const d = probe(file);
    const b = speechBounds(file, d);
    // выравниваем по средней громкости САМОЙ РЕЧИ, не по пику
    const mn = spawnSync(
      ffmpeg,
      ['-hide_banner', '-ss', String(b.head), '-t', String(b.speech), '-i', file, '-af', 'volumedetect',
        '-f', 'null', '/dev/null'],
      { encoding: 'utf8' },
    );
    const mean = Number((((mn.stderr || '').match(/mean_volume: (-?[0-9.]+)/) || [])[1]) ?? -19);
    const peak = level(file, 'max_volume') ?? -1;
    let gain = Math.min(20, Math.max(-12, -19 - mean));
    gain = Math.min(gain, -0.5 - peak);
    return { name, file, head: b.head, speech: b.speech, gain: Math.round(gain * 10) / 10 };
  });

  const speechTotal = parts.reduce((s, p) => s + p.speech, 0);
  const want = Math.max(MIN, speechTotal + (parts.length ? PAD : 0));
  const srcLen = cue.end - cue.start;
  // слайд держим ровно столько, сколько нужно речи; если речи нет — как в исходнике
  const dur = parts.length ? want : srcLen;

  segs.push({ ...cue, index: i, parts, srcLen, dur, speechTotal });
});

const totalIn = segs.reduce((s, x) => s + x.srcLen, 0);
const totalOut = segs.reduce((s, x) => s + x.dur, 0);

console.log(`  слайд | исходник | станет | речь | растяжение`);
segs.forEach((s) => {
  const k = s.dur / s.srcLen;
  console.log(
    `  ${String(s.index + 1).padStart(5)} | ${s.srcLen.toFixed(2).padStart(7)}с | ` +
      `${s.dur.toFixed(2).padStart(5)}с | ${s.speechTotal.toFixed(2).padStart(5)}с | ` +
      `×${k.toFixed(2)}${k > 2.2 ? '  (очень сильное — текст длинный)' : ''}`,
  );
});
console.log(`  ИТОГО: ${totalIn.toFixed(1)}с → ${totalOut.toFixed(1)}с`);
if (dry) process.exit(0);

// ── сборка ────────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync('/tmp/reflow-');
const list = [];

segs.forEach((s, i) => {
  const out = path.join(tmp, `seg${String(i).padStart(3, '0')}.mp4`);
  const k = s.dur / s.srcLen;
  // видео: вырезаем слайд и растягиваем по времени (текст печатается ровно
  // за время произнесения — синхронно по построению)
  const vf =
    `trim=start=${s.srcStart ?? s.start}:end=${s.srcEnd ?? s.end},` +
    `setpts=PTS-STARTPTS,setpts=PTS*${k.toFixed(6)},fps=60`;

  const args = ['-y', '-loglevel', 'error', '-i', source];
  const af = [];
  s.parts.forEach((p, j) => {
    args.push('-i', p.file);
    af.push(
      `[${j + 1}:a]volume=${p.gain.toFixed(2)}dB,` +
        `atrim=start=${p.head.toFixed(3)},asetpts=N/${SR}/TB,` +
        `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[a${j}]`,
    );
  });
  const n = s.parts.length;
  let afilter;
  if (n === 0) {
    afilter = `anullsrc=r=${SR}:cl=mono,atrim=0:${s.dur.toFixed(3)}[aout]`;
  } else {
    // небольшая пауза между фразами внутри слайда
    const gap = 0.22;
    const withGaps = [];
    s.parts.forEach((p, j) => {
      const pad = Math.ceil((p.speech + gap) * SR);
      withGaps.push(`[a${j}]apad=pad_len=${pad},atrim=0:${(p.speech + gap).toFixed(3)}[g${j}]`);
    });
    afilter =
      af.join(';') +
      ';' +
      withGaps.join(';') +
      ';' +
      `${s.parts.map((_, j) => `[g${j}]`).join('')}concat=n=${n}:v=0:a=1[cat]` +
      `;[cat]apad=pad_len=${Math.ceil((s.dur + 1) * SR)},atrim=0:${s.dur.toFixed(3)},` +
      `afade=t=out:st=${Math.max(0, s.dur - 0.03).toFixed(3)}:d=0.03[aout]`;
  }

  args.push(
    '-filter_complex',
    `[0:v]${vf}[vout];${afilter}`,
    '-map', '[vout]', '-map', '[aout]',
    '-t', s.dur.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-ar', String(SR), '-ac', '1',
    out,
  );
  execFileSync(ffmpeg, args, { stdio: 'pipe' });
  list.push(`file '${out}'`);
  process.stdout.write(`\r  собрано слайдов: ${i + 1}/${segs.length}   `);
});
console.log('');

const listFile = path.join(tmp, 'list.txt');
fs.writeFileSync(listFile, list.join('\n') + '\n');
const final = path.join('media', 'video', `${id}-reflow.mp4`);
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy', '-movflags', '+faststart', final],
  { stdio: 'pipe' },
);
const outDur = probe(final);
console.log(`  ✅ ${final} — ${outDur.toFixed(1)} с, ${(fs.statSync(final).size / 1048576).toFixed(1)} МБ`);
console.log(`  (было ${totalIn.toFixed(1)} с, стало ${totalOut.toFixed(1)} с)`);
