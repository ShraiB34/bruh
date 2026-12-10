#!/usr/bin/env node
// retime.mjs — пересборка участка ролика: подпись висит столько, сколько нужно
// её прочитать, и фраза начинается вместе с ней.
//
// Зачем это Попову: с 1:00 подписи сменяются каждые 1,2–1,4 с при 4–8 словах на
// каждой — прочитать невозможно, текст «пролетает». Диктор при этом идёт в своём
// темпе, и кажется, что он за подписями не поспевает.
//
// Что делает скрипт:
//   • ставит каждую фразу в момент появления ПЕРВОЙ карточки её группы;
//   • карточке даёт время на чтение (words / wordsPerSec), но не меньше
//     исходного, чтобы текст не начал мелькать;
//   • файлы озвучки НЕ меняет: те же mp3, та же громкость, тот же темп речи;
//   • кадры и звук за пределами участка не меняет;
//   • порядок и текст слайдов не меняет.
//
// Использование: node tools/retime.mjs <id> [--dry]
//
// Настройки: media/voice/<id>/retime.json
// {
//   "region": { "from": 57.7167, "to": 71.5 },  видео: границы карточек участка
//   "audio":  { "from": 57.08,  "to": 71.5 },   звук: границы — ОБЯЗАТЕЛЬНО в паузах
//   "wordsPerSec": 3.2,                          скорость чтения подписи
//   "air": 0.35,                                 воздух после последнего слова
//   "cards": [ { "at": 57.7167, "words": 5 }, ... ],
//   "phrases": [ { "seg": "v12.mp3", "cards": [0, 1, 2, 3] }, ... ]
// }
//
// Границы звука (audio) и видео (region) разные намеренно: видео режем по
// границе карточки, а звук — по тишине. Иначе на стыке обрывается слово.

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
const cuesCfg = JSON.parse(fs.readFileSync(path.join(dir, 'cues.json'), 'utf8'));
const video = path.join(ROOT, rc.source || `media/video/${id}.mp4`);
if (!exists(video)) {
  console.error(`Нет видео ${path.relative(ROOT, video)}`);
  process.exit(1);
}

const FPS = rc.fps ?? 60;
const SR = 44100;
const WPS = rc.wordsPerSec ?? 3.2;
const AIR = rc.air ?? 0.35;
const FROM = rc.region.from;
const TO = rc.region.to;
const AFROM = rc.audio?.from ?? FROM;
const ATO = rc.audio?.to ?? TO;
// фактический темп речи в собранном ролике: voice-over растягивал фразы по окнам
const TEMPO = rc.tempo ?? cuesCfg.speechSpeed ?? 1;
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
  const groupWords = p.cards.reduce((a, ci) => a + (cards[ci].words || 0), 0);
  if (!groupWords) {
    console.error(`${p.seg}: у карточек ${p.cards.join(',')} не указано число слов`);
    process.exit(1);
  }
  return { seg: p.seg, file, group: p.cards, groupWords, speech: raw / TEMPO, head: b.head, gain: gainFor(file, b.head, raw) };
});

// ── 2. длительности карточек ──────────────────────────────────────────────
// Карточки без своей фразы оставляем как были — их подпись уже озвучена
// предыдущей фразой (она звучит до участка).
const plan = cards.slice(0, -1).map((c, ci) => {
  const srcLen = cards[ci + 1].at - c.at;
  return { ci, from: c.at, to: cards[ci + 1].at, srcLen, words: c.words || 0, dur: srcLen, phrase: null };
});

// Группа карточек живёт ровно столько, сколько диктор произносит фразу
// (плюс воздух после последнего слова). Внутри группы время делим
// ПРОПОРЦИОНАЛЬНО ЧИСЛУ СЛОВ — тогда карточка исчезает вместе с последним
// словом своей подписи, ни раньше, ни позже. Это и есть синхронизация.
//
// Если суммарно на чтение нужно больше времени, чем длится речь (words/WPS),
// группа растягивается до времени чтения — пусть лучше повисит, чем промелькнёт.
phrases.forEach((ph) => {
  const group = plan.filter((p) => ph.group.includes(p.ci));
  const sumWords = group.reduce((a, p) => a + p.words, 0);
  const sumSrc = group.reduce((a, p) => a + p.srcLen, 0);
  const total = Math.max(sumSrc, ph.speech + AIR, sumWords / WPS);
  // Добавочное время делим по словам, исходную длину каждой карточки
  // сохраняем как минимум: ни одна не должна стать короче, чем была, —
  // иначе на ней получится ускорение, а пользователь просил замедлить.
  group.forEach((p) => {
    p.phrase = ph.seg;
    // доля по словам, но не короче исходной длительности карточки
    p.dur = Math.max(p.srcLen, (total * p.words) / sumWords);
  });
});

let t = FROM;
plan.forEach((p) => {
  p.at = t;
  t += p.dur;
});

const regionOldLen = TO - FROM;
const regionNewLen = t - FROM;
const delta = regionNewLen - regionOldLen;
const srcDur = probe(video);
const totalOut = srcDur + delta;
const phraseAt = phrases.map((ph) => plan.find((p) => p.ci === ph.group[0]).at);

let bad = 0;
phrases.forEach((ph, i) => {
  const next = phraseAt[i + 1];
  if (next !== undefined && phraseAt[i] + ph.speech > next + 0.02) {
    console.log(`  ⚠ ${ph.seg}: речь длиннее своих карточек на ${(phraseAt[i] + ph.speech - next).toFixed(2)} с`);
    bad++;
  }
  if (phraseAt[i] + ph.speech > FROM + regionNewLen + 0.02) {
    console.log(`  ⚠ ${ph.seg}: речь выходит за участок — расширьте region.to`);
    bad++;
  }
});

console.log(`  участок ${FROM.toFixed(2)}–${TO.toFixed(2)} с: ${regionOldLen.toFixed(2)} с → ${regionNewLen.toFixed(2)} с (+${delta.toFixed(2)} с)`);
console.log('  карт. | было  | станет | ×     | слов | чтение | фраза');
plan.forEach((p) => {
  const read = p.words ? (p.words / p.dur).toFixed(1) : '—';
  console.log(`  ${String(p.ci).padStart(5)} | ${p.srcLen.toFixed(2)}с | ${p.dur.toFixed(2).padStart(5)}с | ` +
    `×${(p.dur / p.srcLen).toFixed(2)} | ${String(p.words).padStart(4)} | ${String(read).padStart(6)} | ${p.phrase ?? '—'}`);
});
console.log('  фраза   | начало | речь   | карточки');
phrases.forEach((ph, i) => {
  console.log(`  ${ph.seg.padEnd(7)} | ${phraseAt[i].toFixed(2).padStart(6)} | ${ph.speech.toFixed(2)}с | ${ph.group.join(',')}`);
});
console.log(`  ролик: ${srcDur.toFixed(1)} с → ${totalOut.toFixed(1)} с`);

// ── 3. новые тайминги для cues.json ───────────────────────────────────────
const retimed = cuesCfg.cues.map((c) => {
  const k = phrases.findIndex((ph) => ph.seg === c.seg);
  if (k >= 0) return { ...c, at: +phraseAt[k].toFixed(2) };
  // Фразы после участка сдвигаются на разницу длительности. Граница — конец
  // ВИДЕО-участка (TO), а не конец звука: фраза, начинающаяся сразу после
  // карточек, тоже уже в новом времени.
  if (c.at >= TO) return { ...c, at: +(c.at + delta).toFixed(2) };
  return c;
});
const newCues = {
  ...cuesCfg,
  videoSpeed: 1,
  tempoLock: TEMPO,
  _комментарий:
    `Участок ${FROM.toFixed(1)}–${TO.toFixed(1)} с пересобран через tools/retime.mjs: ` +
    `фразы начинаются с появлением своей карточки, карточки держатся столько, сколько ` +
    `нужно на чтение (${WPS} слова/с). Речь не ускорялась, файлы фраз те же.`,
  cues: retimed,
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

// ── 4. видео: [0..FROM] + карточки новой длины + [TO..конец] ──────────────
// Режем и растягиваем КАЖДЫЙ кусок отдельным запуском, потом склеиваем
// concat-демуксером. В одном filter_complex этот ffmpeg (2018) путает
// таймстемпы у trim после setpts — вторая половина ролика застывает.
const pieces = [{ from: 0, to: FROM, dur: FROM }];
plan.forEach((p) => pieces.push({ from: p.from, to: p.to, dur: p.dur }));
pieces.push({ from: TO, to: srcDur, dur: srcDur - TO });

const partFiles = [];
pieces.forEach((p, i) => {
  const k = p.dur / Math.max(0.01, p.to - p.from);
  const file = path.join(tmp, `part${String(i).padStart(3, '0')}.mp4`);
  execFileSync(
    ffmpeg,
    ['-y', '-loglevel', 'error',
      '-ss', p.from.toFixed(4), '-t', (p.to - p.from).toFixed(4), '-i', video,
      '-vf', `setpts=PTS*${k.toFixed(6)},fps=${FPS},setsar=1`,
      '-t', p.dur.toFixed(4),
      '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', file],
    { stdio: 'pipe' },
  );
  partFiles.push(file);
});

const outVideo = path.join(tmp, 'video.mp4');
const listFile = path.join(tmp, 'parts.txt');
fs.writeFileSync(listFile, partFiles.map((f) => `file '${f}'`).join('\n') + '\n');
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy', '-movflags', '+faststart', outVideo],
  { stdio: 'pipe' },
);
console.log('  видео пересобрано');

// ── 5. звук ───────────────────────────────────────────────────────────────
// до участка — исходник до тишины [0..AFROM]; внутри — пауза до первой
// карточки + фразы на своих местах + тишина до конца участка; после — исходник
// с ATO, так что слова на стыках не рвутся.
// «Середина» покрывает звук, который мы заменили, В НОВОМ ВРЕМЕНИ:
// от AFROM до конца участка, плюс ещё необработанный кусок видео до ATO
// (он не менялся, поэтому просто прибавляется как есть).
const midLen = (FROM + regionNewLen) + (ATO - TO) - AFROM;
// вход 0 — пересобранное видео (кадры), вход 1 — исходник (крайние участки
// звука, они там не менялись), входы 2.. — файлы фраз
const inputs = ['-i', video];
const f = [];

f.push(`[1:a]atrim=0:${AFROM.toFixed(3)},asetpts=N/${SR}/TB,` +
  `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[ahead]`);

const mid = [];
let cursor = 0;
let idx = 1; // номер метки для кусков тишины
phrases.forEach((ph, i) => {
  // смещение внутри «середины»: от начала тишины (AFROM) до начала карточки
  const at = phraseAt[i] - AFROM;
  if (at > cursor + 0.001) {
    f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${(at - cursor).toFixed(3)},` +
      `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[m${idx}]`);
    mid.push(`[m${idx}]`);
    idx++;
  }
  inputs.push('-i', ph.file);
  const inputIdx = i + 2;
  f.push(`[${inputIdx}:a]volume=${ph.gain.toFixed(2)}dB,atrim=start=${ph.head.toFixed(3)},` +
    `asetpts=N/${SR}/TB,atempo=${TEMPO.toFixed(4)},aresample=${SR},` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono,` +
    `apad=pad_len=${Math.ceil((ph.speech + 0.6) * SR)},atrim=0:${ph.speech.toFixed(3)},` +
    `afade=t=out:st=${Math.max(0, ph.speech - 0.03).toFixed(3)}:d=0.03[m${idx}]`);
  mid.push(`[m${idx}]`);
  idx++;
  cursor = Math.max(cursor, at + ph.speech);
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

fs.writeFileSync(path.join(dir, 'cues.retimed.json'), JSON.stringify(newCues, null, 2) + '\n');
console.log(`\n  ✅ ${path.relative(ROOT, out)} — ${probe(out).toFixed(1)} с, ` +
  `${(fs.statSync(out).size / 1048576).toFixed(1)} МБ`);
console.log(`   новые тайминги: ${path.relative(ROOT, path.join(dir, 'cues.retimed.json'))}`);
