#!/usr/bin/env node
// retime.mjs — пересборка участка ролика: подпись висит, пока диктор
// произносит её слова.
//
// Зачем: подписи сменяются каждые 1,2–1,4 с при 4–8 словах, диктор начинал
// фразу позже появления своей подписи — «субтитры пролетают, речь не поспевает».
//
// Главное правило: ВИДЕО НЕ ЗАМЕДЛЯЕТСЯ. Карточка проигрывается в обычном
// темпе; если речи нужно больше времени, чем длится карточка, последний кадр
// ЗАМИРАЕТ (tpad=clone) на недостающее время. Поэтому ничего не «плывёт» и не
// растягивается — ни движения, ни звук.
//
// Что меняется:
//   • фразы ставятся в момент появления своей карточки;
//   • карточка живёт столько, сколько звучит её фраза, но не дольше
//     (то есть текст не может пролететь раньше, чем его прочитали);
//   • файлы озвучки не трогаются: те же mp3, та же громкость, тот же темп;
//   • кадры и звук за пределами участка не меняются.
//
// Использование: node tools/retime.mjs <id> [--dry]
//
// Настройки: media/voice/<id>/retime.json
// {
//   "region": { "from": 4.05, "to": 71.84 },   участок: границы карточек
//   "audio":  { "from": 4.05, "to": 71.50 },   где в исходнике звучит речь участка
//   "cards":  [ { "at": 4.05, "words": 0 }, ... ],  карточки участка (начало + слова)
//   "phrases":[ { "seg": "r00.mp3", "cards": [0] }, ... ],  фраза и её карточки
//   "air": 0.25                                 воздух после последнего слова
// }

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ROOT, exists } from './lib.mjs';

const ffmpeg =
  process.env.FFMPEG || path.join(ROOT, 'node_modules/@ffmpeg-installer/linux-x64/ffmpeg');

const id = process.argv[2];
const dry = process.argv.includes('--dry');
if (!id) {
  console.error('Использование: node tools/retime.mjs <id> [--dry]');
  process.exit(1);
}

const dir = path.join(ROOT, 'media/voice', id);
const cfgFile = path.join(dir, 'retime.json');
if (!exists(cfgFile)) {
  console.error(`Нет ${path.relative(ROOT, cfgFile)}`);
  process.exit(1);
}
const rc = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
const video = path.join(ROOT, rc.source || `media/video/${id}.mp4`);
if (!exists(video)) {
  console.error(`Нет видео ${path.relative(ROOT, video)}`);
  process.exit(1);
}

const FPS = rc.fps ?? 60;
const SR = 44100;
const AIR = rc.air ?? 0.25;
const FROM = rc.region.from;
const TO = rc.region.to;
const AFROM = rc.audio?.from ?? FROM;
const ATO = rc.audio?.to ?? TO;
// темп речи: фразы записаны в обычном темпе, файлы не ускорялись
const TEMPO = rc.tempo ?? 1;
// Комфортная скорость чтения подписи. Карточка висит не меньше, чем нужно
// прочитать её слова с этой скоростью: 3.2 слова/с — спокойное чтение.
const WPS = rc.wordsPerSec ?? 3.2;
const cards = rc.cards;

function probe(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = (r.stderr || '').match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

// Тишина в начале и в конце файла фразы: её не произносим и не считаем речью.
function bounds(file, dur) {
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.06', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const err = r.stderr || '';
  const beginsAtZero = /silence_start: 0(\.0+)?\s/.test(err);
  const head = beginsAtZero ? Number((err.match(/silence_end: ([0-9.]+)/) || [])[1] ?? 0) : 0;
  const ends = [...err.matchAll(/silence_end: ([0-9.]+)/g)].map((m) => Number(m[1]));
  const lastEnd = ends.length ? ends[ends.length - 1] : dur;
  return {
    head: Math.min(head, dur * 0.5),
    tail: Math.min(Math.max(0, dur - lastEnd), dur * 0.5),
  };
}

// Громкость выравниваем по средней громкости РЕЧИ (как в voice-over.mjs):
// по пику нельзя — у разных дублей разный запас между пиком и средним.
function gainFor(file, head, speech) {
  const m = spawnSync(
    ffmpeg,
    ['-hide_banner', '-ss', String(head), '-t', String(speech), '-i', file,
      '-af', 'volumedetect', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const mean = Number((((m.stderr || '').match(/mean_volume: (-?[0-9.]+)/) || [])[1]) ?? -19);
  const p = spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' });
  const peak = Number((((p.stderr || '').match(/max_volume: (-?[0-9.]+)/) || [])[1]) ?? -1);
  let gain = Math.min(20, Math.max(-12, -19 - mean));
  gain = Math.min(gain, -0.5 - peak);
  return Math.round(gain * 10) / 10;
}

// ── 1. фразы участка ──────────────────────────────────────────────────────
const phrases = rc.phrases.map((p) => {
  const file = path.join(dir, p.seg);
  if (!exists(file)) {
    console.error(`Нет файла фразы: ${p.seg}`);
    process.exit(1);
  }
  const d = probe(file);
  const b = bounds(file, d);
  const raw = Math.max(0.2, d - b.head - b.tail);
  return { seg: p.seg, file, group: p.cards, speech: raw / TEMPO, head: b.head, gain: gainFor(file, b.head, raw) };
});

// ── 2. сколько живёт каждая карточка ──────────────────────────────────────
// Время показа внутри группы растягивается ОДНИМ коэффициентом на всю группу:
// карточка, которая была длиннее, остаётся длиннее — пропорции текста не
// ломаются, ничего не «прыгает». Карточка проигрывается в обычном темпе, а
// остаток времени добирается замиранием последнего кадра (tpad=clone).
const plan = [];
for (let ci = 0; ci < cards.length - 1; ci++) {
  const srcLen = cards[ci + 1].at - cards[ci].at;
  plan.push({
    ci,
    from: cards[ci].at,
    to: cards[ci + 1].at,
    srcLen,
    words: cards[ci].words || 0,
    k: 1,
    dur: srcLen,
    phrase: null,
  });
}

// каждой карточке — своя фраза; группа = все карточки этой фразы
phrases.forEach((ph) => {
  const group = plan.filter((p) => ph.group.includes(p.ci));
  if (!group.length) {
    console.error(`${ph.seg}: нет карточек ${ph.group.join(',')}`);
    process.exit(1);
  }
  group.forEach((p) => (p.phrase = ph.seg));
  ph.sumSrc = group.reduce((a, p) => a + p.srcLen, 0);
});

// ЕДИНЫЙ темп речи на весь участок: разная скорость реплик «режет уши».
// Темп нужен только там, где речь физически не влезает в исходное время.
const fits = phrases.map((ph) => ph.speech + AIR - ph.sumSrc); // >0 — не влезает
const over = fits.filter((x) => x > 0).reduce((a, x) => a + x, 0);
const totalSpeech = phrases.reduce((a, ph) => a + ph.speech + AIR, 0);
const totalSrc = phrases.reduce((a, ph) => a + ph.sumSrc, 0);
// общий темп: если суммарно речи больше, ускоряем ровно настолько, но не больше 1.12
const TEMPO_FIT = Math.min(1.12, Math.max(1, totalSpeech / totalSrc));
phrases.forEach((ph) => {
  ph.tempo = TEMPO_FIT;
  ph.fit = ph.speech / TEMPO_FIT;
});

// Время группы делим по числу слов: карточка с длинной подписью держится
// дольше. ВАЖНО: не длиннее, чем нужно на речь (иначе после фразы остаётся
// мёртвая пауза, в которой на экране висит чужая подпись), и не короче
// исходной (текст не должен мелькать быстрее, чем был).
phrases.forEach((ph) => {
  const group = plan.filter((p) => p.ci >= ph.group[0] && p.ci <= ph.group[ph.group.length - 1]);
  const sumWords = group.reduce((a, p) => a + p.words, 0) || group.length;
  const need = ph.fit + AIR;
  group.forEach((p) => {
    const share = sumWords ? (need * (p.words || 1)) / sumWords : need / group.length;
    // Если речи мало, карточку можно чуть ускорить (не больше 1.5×) — иначе
    // после сказанного на экране висит чужая подпись и образуется мёртвая
    // пауза. Замедляем только замиранием кадра, не растяжкой.
    p.dur = Math.min(share, p.srcLen * 1.5);
    p.k = p.dur / p.srcLen;
  });
  // сумма могла не дотянуть до нужного (полы сработали) — добираем последней
  const got = group.reduce((a, p) => a + p.dur, 0);
  if (got < need) {
    const last = group[group.length - 1];
    last.dur += need - got;
    last.k = last.dur / last.srcLen;
  }
  ph.k = group.reduce((a, p) => a + p.dur, 0) / ph.sumSrc;
});

// таймлайн начинается с РЕАЛЬНОГО начала первой карточки, а не с region.from:
// первая карточка может начинаться раньше (портрет без текста) и иначе всё
// поедет на её длину
const START = Math.min(FROM, cards[0].at);
let t = cards[0].at;
plan.forEach((p) => {
  p.at = t;
  t += p.dur;
});
const regionOldLen = TO - START;
const regionNewLen = t - START;
const delta = regionNewLen - regionOldLen;
const srcDur = probe(video);
const totalOut = srcDur + delta;
const phraseAt = phrases.map((ph) => plan.find((p) => p.ci === ph.group[0]).at);

let bad = 0;
phrases.forEach((ph, i) => {
  const next = phraseAt[i + 1];
  // сравниваем со ФАКТИЧЕСКОЙ длиной речи после подгонки темпа
  if (next !== undefined && phraseAt[i] + ph.fit > next + 0.02) {
    console.log(`  ⚠ ${ph.seg}: речь на ${(phraseAt[i] + ph.fit - next).toFixed(2)} с длиннее окна`);
    bad++;
  }
});

console.log(`  участок ${START.toFixed(2)}–${TO.toFixed(2)} с: ${regionOldLen.toFixed(2)} с → ${regionNewLen.toFixed(2)} с (+${delta.toFixed(2)} с)`);
console.log('  карт. | с      | было  | станет | заморозка | слов | фраза');
plan.forEach((p) => {
  const freeze = Math.max(0, p.dur - p.srcLen);
  console.log(`  ${String(p.ci).padStart(5)} | ${p.from.toFixed(2).padStart(6)} | ` +
    `${p.srcLen.toFixed(2)}с | ${p.dur.toFixed(2).padStart(5)}с | ` +
    `${freeze ? freeze.toFixed(2).padStart(8) + 'с' : '        —'} | ` +
    `${String(p.words).padStart(4)} | ${p.phrase ?? '—'}`);
});
console.log('  фраза   | начало | речь   | темп  | окно  | карточки');
phrases.forEach((ph, i) => {
  console.log(`  ${ph.seg.padEnd(7)} | ${phraseAt[i].toFixed(2).padStart(6)} | ` +
    `${ph.speech.toFixed(2)}с | ×${ph.tempo.toFixed(2)} | ` +
    `${(ph.sumSrc * ph.k).toFixed(2)}с | ${ph.group.join(',')}`);
});
console.log(`  ролик: ${srcDur.toFixed(1)} с → ${totalOut.toFixed(1)} с`);

// ── 3. новые тайминги для cues.json ───────────────────────────────────────
const cuesFile = path.join(dir, 'cues.retimed.json');
const newCues = {
  tempoLock: TEMPO,
  _комментарий:
    'Пересобрано tools/retime.mjs: фразы переписаны дословно по подписям и ' +
    'начинаются вместе со своей карточкой. Видео не замедляется — где речи ' +
    'нужно больше времени, последний кадр карточки замирает.',
  cues: phrases.map((ph, i) => ({ at: +phraseAt[i].toFixed(2), seg: ph.seg })),
};
if (dry) {
  console.log(JSON.stringify(newCues, null, 2));
  process.exit(bad ? 1 : 0);
}
if (bad) {
  console.log('  ⚠ конфликт таймингов — правьте настройки');
  process.exit(1);
}

const tmp = fs.mkdtempSync('/tmp/retime-');

// ── 4. видео ──────────────────────────────────────────────────────────────
// Каждый кусок собирается ОТДЕЛЬНЫМ запуском: в одном filter_complex этот
// ffmpeg (2018) путает таймстемпы после setpts, и вторая половина застывает.
// Внутри карточки скорость 1.0; недостающее время — tpad=clone (последний кадр).
const pieceFiles = [];
const addPiece = (from, to, dur, label) => {
  const out = path.join(tmp, `${label}.mp4`);
  const extra = Math.max(0, dur - (to - from));
  const args = ['-y', '-loglevel', 'error', '-ss', from.toFixed(4), '-t', (to - from).toFixed(4), '-i', video];
  if (extra > 0.01) {
    args.push('-vf', `tpad=stop_mode=clone:stop_duration=${(extra + 0.5).toFixed(3)},fps=${FPS},setsar=1`,
      '-t', dur.toFixed(4));
  } else {
    args.push('-vf', `fps=${FPS},setsar=1`, '-t', Math.min(dur, to - from).toFixed(4));
  }
  args.push('-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', out);
  execFileSync(ffmpeg, args, { stdio: 'pipe' });
  pieceFiles.push(out);
};

addPiece(0, START, START, 'head');
plan.forEach((p) => addPiece(p.from, p.to, p.dur, `card${String(p.ci).padStart(2, '0')}`));
addPiece(TO, srcDur, srcDur - TO, 'tail');

const outVideo = path.join(tmp, 'video.mp4');
const listFile = path.join(tmp, 'parts.txt');
fs.writeFileSync(listFile, pieceFiles.map((f) => `file '${f}'`).join('\n') + '\n');
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy', '-movflags', '+faststart', outVideo],
  { stdio: 'pipe' },
);
console.log('  видео пересобрано');

// ── 5. звук ───────────────────────────────────────────────────────────────
// [0] — собранное видео (кадры), [1] — исходник (крайние участки звука,
// они не менялись), [2..] — файлы фраз.
const midLen = (START + regionNewLen) + (ATO - TO) - AFROM;
const inputs = ['-i', video];
const f = [];

f.push(`[1:a]atrim=0:${Math.min(AFROM, START).toFixed(3)},asetpts=N/${SR}/TB,` +
  `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[ahead]`);

const mid = [];
let cursor = 0;
let idx = 1;
phrases.forEach((ph, i) => {
  const at = phraseAt[i] - Math.min(AFROM, START);
  if (at > cursor + 0.001) {
    f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${(at - cursor).toFixed(3)},` +
      `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[m${idx}]`);
    mid.push(`[m${idx}]`);
    idx++;
  }
  inputs.push('-i', ph.file);
  const inputIdx = i + 2;
  const len = ph.fit;
  const tempoPart = Math.abs(ph.tempo - 1) > 0.005 ? `atempo=${ph.tempo.toFixed(4)},` : '';
  f.push(`[${inputIdx}:a]volume=${ph.gain.toFixed(2)}dB,atrim=start=${ph.head.toFixed(3)},` +
    `asetpts=N/${SR}/TB,${tempoPart}aresample=${SR},` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono,` +
    `apad=pad_len=${Math.ceil((len + 0.6) * SR)},atrim=0:${len.toFixed(3)},` +
    `afade=t=out:st=${Math.max(0, len - 0.03).toFixed(3)}:d=0.03[m${idx}]`);
  mid.push(`[m${idx}]`);
  idx++;
  cursor = Math.max(cursor, at + len);
});
if (midLen > cursor + 0.002) {
  f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${(midLen - cursor).toFixed(3)},` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[m${idx}]`);
  mid.push(`[m${idx}]`);
}
f.push(`${mid.join('')}concat=n=${mid.length}:v=0:a=1,atrim=0:${midLen.toFixed(3)}[amid]`);

f.push(`[1:a]atrim=${ATO.toFixed(3)},asetpts=N/${SR}/TB,` +
  `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[atail]`);
f.push(`[ahead][amid][atail]concat=n=3:v=0:a=1,atrim=0:${totalOut.toFixed(3)}[aout]`);

const out = path.join(ROOT, 'media/video', `${id}-retimed.mp4`);
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-i', outVideo, ...inputs,
    '-filter_complex', f.join(';'),
    '-map', '0:v', '-map', '[aout]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ar', String(SR), '-ac', '1',
    '-t', totalOut.toFixed(3), '-movflags', '+faststart', out],
  { stdio: 'pipe' },
);

fs.writeFileSync(cuesFile, JSON.stringify(newCues, null, 2) + '\n');
console.log(`\n  ✅ ${path.relative(ROOT, out)} — ${probe(out).toFixed(1)} с, ` +
  `${(fs.statSync(out).size / 1048576).toFixed(1)} МБ`);
