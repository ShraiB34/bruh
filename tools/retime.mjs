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
// Разрешать заморозку последнего кадра. По умолчанию НЕТ: заморозка видна как
// «кадр повторился». Лишнее время лучше отдать равномерному замедлению.
const FREEZE_MAX = rc.freezeMax ?? 0.6;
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
  // Разбираем события ПО ПОРЯДКУ. Раньше «хвост» брался от последнего
  // silence_end: если файл заканчивается речью, последним событием оказывалась
  // пауза из СЕРЕДИНЫ, и весь остаток считался тишиной и отрезался —
  // это и обрывало фразы на полуслове.
  const ev = [...err.matchAll(/silence_(start|end): ([0-9.]+)/g)]
    .map((m) => ({ kind: m[1], t: Number(m[2]) }));
  const head = ev[0]?.kind === 'start' && ev[0].t < 0.01
    ? Math.min(ev[1]?.kind === 'end' ? ev[1].t : 0, dur * 0.5) : 0;
  const lastEv = ev[ev.length - 1];
  const tail = lastEv?.kind === 'start'
    ? Math.min(Math.max(0, dur - lastEv.t), dur * 0.5) : 0;
  return { head, tail };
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
    still: cards[ci].still ?? (rc.stillFrom !== undefined ? ci < rc.stillFrom : false),
    // живая карточка: длинное видео без смены слайда в исходнике. Такие нельзя
    // замедлять сильнее 1.35 — иначе видно, что видео «поплыло»
    live: (cards[ci + 1].at - cards[ci].at) > (rc.liveMin ?? 5.5),
    cfgSlow: cards[ci].liveSlow,
    hold: cards[ci].hold === true,
    typedTo: cards[ci].typedAt ?? cards[ci + 1].at,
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

// Речь звучит в СВОЁМ темпе — скорость диктора не меняем вообще.
// Требование «подстраивать экран под речь» выполняется целиком: ниже время
// карточек считается от длительности реплик, а не наоборот.
const TEMPO_FIT = rc.tempoFit ?? 1;
// «писать с»: сколько секунд карточки проходит, прежде чем подпись допечатана.
// На это время сдвигается речь, и на столько же растягивается сама карточка.
phrases.forEach((ph) => {
  const first = cards[ph.group[0]];
  const typed = rc.typedShift ? ph.group.map((ci) => cards[ci]?.typedAt).find((v) => typeof v === 'number') : undefined;
  ph.delay = typeof typed === 'number' ? Math.max(0, typed - first.at) : 0;
});
phrases.forEach((ph) => {
  // Скорость звука и длина окна обязаны считаться от ОДНОГО темпа: раньше окно
  // считалось по TEMPO, а звук ускорялся на TEMPO_FIT (=1), из-за чего каждая
  // реплика не влезала в окно и обрывалась.
  ph.tempo = TEMPO * TEMPO_FIT;
  ph.fit = ph.speech * TEMPO_FIT;
});

// Время карточек. Источник времени — РЕЧЬ, но у неё есть разумные пределы:
// оживить статичный кадр можно только замедлением, а сильное замедление
// видно как «стоп-кадр». Поэтому:
//   • каждая карточка может замедлиться не больше, чем до SPEED_SLOW×
//     исходной длины, и ускориться не больше, чем до исходной ÷ SPEED_FAST;
//   • что не влезло в эти пределы — уходит в заморозку последнего кадра,
//     а она допустима только на карточках БЕЗ движения (фото, логотип, схема);
//     на «живых» карточках при этом растягивается время удержания, но не темп.
const SPEED_SLOW = rc.speedSlow ?? 1.30;
const SPEED_FAST = rc.speedFast ?? 1.60;
const LIVE_PENALTY = rc.livePenalty ?? 2.2;

phrases.forEach((ph) => {
  const group = plan.filter((p) => p.ci >= ph.group[0] && p.ci <= ph.group[ph.group.length - 1]);
  const sumSrc = group.reduce((a, p) => a + p.srcLen, 0) || group.length;
  const budget = ph.fit + AIR + (ph.delay ?? 0);
  // «вес» карточки: без движения она дешевле, поэтому ей достанется больше
  // времени, а живой карточке — меньше (её темп берегём)
  group.forEach((p) => {
    p.w = (p.srcLen || 0.3) * (p.still ? 1 : LIVE_PENALTY);
    p.lo = p.srcLen / SPEED_FAST;
    const slowCap = cards[p.ci].liveSlow ?? (p.live ? (rc.liveSlow ?? 1.35) : (p.still ? 99 : SPEED_SLOW));
    p.hi = p.srcLen * slowCap;
  });
  const sumW = group.reduce((a, p) => a + p.w, 0) || group.length;
  group.forEach((p) => (p.dur = budget * (p.w / sumW)));
  // подтягиваем в пределы «водой», остаток — в заморозку статичным
  for (let guard = 0; guard < 6; guard++) {
    let left = 0;
    const free = [];
    group.forEach((p) => {
      if (p.dur < p.lo) { left -= p.lo - p.dur; p.dur = p.lo; }
      else if (p.dur > p.hi) { left += p.dur - p.hi; p.dur = p.hi; }
      else free.push(p);
    });
    if (Math.abs(left) < 0.01 || !free.length) break;
    const sumFW = free.reduce((a, p) => a + p.w, 0) || free.length;
    free.forEach((p) => (p.dur += left * (p.w / sumFW)));
  }
  const got = group.reduce((a, p) => a + p.dur, 0);
  ph.k = got / (ph.sumSrc || 1);
  ph.window = got;
  ph.pause = 0;
});

// таймлайн начинается с РЕАЛЬНОГО начала первой карточки, а не с region.from:
// первая карточка может начинаться раньше (портрет без текста) и иначе всё
// поедет на её длину
// начало первой карточки; левее него — заставка, её звук берем/гасим по настройке
const START = cards[0].at;
const HEAD_SILENT = rc.headSilent === true;
let t = cards[0].at;
plan.forEach((p) => {
  p.at = t;
  t += p.dur;
});
// Граница участка = конец последней ОЗВУЧЕННОЙ карточки. Карточки без реплики
// (переход «Значение вклада» и далее) в переделанный участок не входят — они
// идут целиком в хвосте. Иначе такой кусок показывался бы дважды: обрезанным
// в конце участка и ещё раз в начале хвоста. Это и был повтор на 1:05-1:10.
const lastNarrated = plan.filter((p) => p.phrase).reduce((m, p) => Math.max(m, p.ci), -1);
const tailFrom = plan.filter((p) => p.phrase).reduce((m, p) => Math.max(m, p.to), TO);
if (lastNarrated < 0) {
  console.error('  ⚠ ни одна карточка не озвучена — проверьте phrases');
  process.exit(1);
}
plan.length = lastNarrated + 1; // всё, что после, отдаём хвосту
const TO_TAIL = tailFrom;
const regionOldLen = TO_TAIL - START;
const regionNewLen = t - START;
const delta = regionNewLen - regionOldLen;
const srcDur = probe(video);
let totalOut = srcDur + delta;
// Речь начинается вместе со своей карточкой. Но если в исходнике подпись
// ДОПЕЧАТЫВАЕТСЯ (анимация появления текста), произносить фразу раньше, чем
// текст дописан, бессмысленно: на экране ещё «АЛЕКСАНДР ГРЭМ БЕЛЛ, РОДИВШИЙСЯ»,
// а диктор уже говорит про отца. Поэтому можно задать «писать с» — точку, когда
// подпись уже целиком на экране, и речь цепляется за неё.
const phraseAt = phrases.map((ph) => {
  const p = plan.find((x) => x.ci === ph.group[0]);
  // Сдвиг речи к моменту «текст дописан» нужен только для живого фрагмента.
  // Для кадра-стопа (hold) текст на экране уже готов, сдвигать нечего.
  if (!rc.typedShift) return p.at;
  const typed = ph.group.map((ci) => cards[ci]?.typedAt).find((v) => typeof v === 'number');
  return typeof typed === 'number' ? p.at + Math.max(0, typed - cards[p.ci].at) : p.at;
});

let bad = 0;
phrases.forEach((ph, i) => {
  const next = phraseAt[i + 1];
  // сравниваем со ФАКТИЧЕСКОЙ длиной речи после подгонки темпа
  if (next !== undefined && phraseAt[i] + ph.fit > next + 0.25) {
    console.log(`  ⚠ ${ph.seg}: речь на ${(phraseAt[i] + ph.fit - next).toFixed(2)} с длиннее окна`);
    bad++;
  }
});

// ролик не должен быть короче последней реплики (иначе её срежет atrim)
const lastEnd = phraseAt[phraseAt.length - 1] + phrases[phrases.length - 1].fit + 0.15;
if (lastEnd > totalOut) totalOut = lastEnd;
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
// ВАЖНО: карточку НЕ замораживаем. Заморозка последнего кадра читается как
// «кадр повторился» (именно так и было на 1:10). Вместо этого карточка
// проигрывается РАВНОМЕРНО медленнее (setpts), то есть плавное замедление —
// движение остаётся движением, просто чуть тише.
//
// Каждый кусок — отдельный запуск: в одном filter_complex этот ffmpeg (2018)
// путает таймстемпы после setpts, и вторая половина ролика застывает.
const pieceFiles = [];
// Находим НЕПОДВИЖНЫЕ участки в исходнике: кадр не меняется больше 0.08с.
// Возвращает список [начало, конец] в секундах.
function stillRuns(from, to) {
  const fps = 10;
  const tmpRaw = path.join(tmp, 'still.raw');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', from.toFixed(3),
    '-t', (to - from).toFixed(3), '-i', video,
    '-vf', `scale=116:172,format=gray,fps=${fps}`, '-f', 'rawvideo', tmpRaw], { stdio: 'pipe' });
  const buf = fs.readFileSync(tmpRaw);
  const N = 116 * 172;
  const n = Math.floor(buf.length / N);
  const d = (a, b) => {
    let c = 0;
    for (let i = 0; i < N; i++) if (Math.abs(buf[a * N + i] - buf[b * N + i]) > 18) c++;
    return (100 * c) / N;
  };
  const runs = [];
  let s = 0;
  for (let i = 1; i < n; i++) {
    if (d(i - 1, s) > 0.05) { runs.push([s, i]); s = i; }
  }
  runs.push([s, n]);
  return runs.filter(([a, b]) => (b - a) / fps > 0.35).map(([a, b]) => [from + a / fps, from + b / fps]);
}

const addPiece = (from, to, dur, label, piece = {}) => {
  const out = path.join(tmp, `${label}.mp4`);
  const srcLen = Math.max(0.02, to - from);
  // Кадр-стоп: в исходнике подпись печатается своим темпом, и живой фрагмент
  // никогда не совпадёт с речью. Если карточка статична по своей сути (текст
  // целиком), берём ОДИН кадр с уже дописанной подписью и держим его ровно
  // столько, сколько звучит реплика — тогда текст и речь совпадают всегда.
  if (piece.hold) {
    const shot = Math.min(to - 0.35, (piece.typedTo ?? to) - 0.10);
    const shotPng = path.join(tmp, `${label}-shot.png`);
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', shot.toFixed(3), '-i', video,
      '-frames:v', '1', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1', shotPng], { stdio: 'pipe' });
    // растягиваем единственный кадр на всю длительность
    const holdOut = path.join(tmp, `${label}-hold.mp4`);
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-loop', '1', '-i', shotPng, '-t', dur.toFixed(3),
      '-vf', `fps=${FPS},setsar=1`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-pix_fmt', 'yuv420p', holdOut], { stdio: 'pipe' });
    pieceFiles.push(holdOut);
    return;
  }
  // k — во сколько раз дольше живёт карточка. Замедляем не сильнее MAX_SLOW:
  // сильное замедление живого кадра читается как «видео зависло». Остаток
  // добираем удержанием последнего кадра (tpad) — это отдельный приём.
  const k = dur / srcLen;
  // статичным кадрам (текст, фото, схема) можно добирать время удержанием
  // последнего кадра; живым — нет, поэтому им разрешено более сильное замедление
  const MAX_SLOW = piece.cfgSlow ?? (piece.still ? 1.10 : (rc.maxSlow ?? 1.35));
  // Если карточка нужна намного дольше исходной, замедлять её нельзя — движение
  // станет незаметным и это читается как стоп-кадр («слайд-шоу»). Вместо этого
  // повторяем кусок несколько раз: картинка продолжает жить.
  if (!piece.still && k > MAX_SLOW * 1.05) {
    const passes = Math.ceil(k / MAX_SLOW);
    const slowOne = k / passes; // замедление внутри одного прохода
    const oneFile = path.join(tmp, `${label}-loop1.mp4`);
    const pf = [];
    if (Math.abs(slowOne - 1) < 0.002) pf.push(`fps=${FPS}`);
    else pf.push(`setpts=(PTS-STARTPTS)*${slowOne.toFixed(6)}`, `fps=${FPS}`);
    pf.push('setsar=1');
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', from.toFixed(4), '-t', srcLen.toFixed(4),
      '-i', video, '-vf', pf.join(','), '-an', '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '20', '-pix_fmt', 'yuv420p', oneFile], { stdio: 'pipe' });
    const lst = path.join(tmp, `${label}-loop.txt`);
    fs.writeFileSync(lst, Array(passes).fill(`file '${oneFile}'`).join('\n') + '\n');
    const outLoop = path.join(tmp, `${label}-looped.mp4`);
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', lst,
      '-t', dur.toFixed(4), '-c', 'copy', outLoop], { stdio: 'pipe' });
    pieceFiles.push(outLoop);
    return;
  }
  const slow = Math.min(k, MAX_SLOW);
  const extra = Math.max(0, dur - srcLen * slow);
  const parts = [];
  if (Math.abs(slow - 1) < 0.002) parts.push(`fps=${FPS}`);
  else parts.push(`setpts=(PTS-STARTPTS)*${slow.toFixed(6)}`, `fps=${FPS}`);
  if (extra > 0.02 && piece.still) parts.push(`tpad=stop_mode=clone:stop_duration=${(extra + 0.4).toFixed(3)}`);
  parts.push('setsar=1');
  const vf = parts.join(',');
  execFileSync(
    ffmpeg,
    ['-y', '-loglevel', 'error', '-ss', from.toFixed(4), '-t', srcLen.toFixed(4), '-i', video,
      '-vf', vf, '-t', dur.toFixed(4),
      '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', out],
    { stdio: 'pipe' },
  );
  pieceFiles.push(out);
};

if (START > 0.05) addPiece(0, START, START, 'head');
plan.forEach((p) => addPiece(p.from, p.to, p.dur, `card${String(p.ci).padStart(2, '0')}`, p));
addPiece(TO_TAIL, srcDur, srcDur - TO_TAIL, 'tail');
// Речь может длиться дольше видео: в самом конце ролик должен ещё идти, пока
// диктор договаривает последнюю фразу. Здесь единственное место, где картинка
// замирает, — на финальном кадре, и только если иначе фразу срежет.
const outSoFar = pieceFiles.reduce((a, f) => a + probe(f), 0);
const lackVideo = Math.max(0, lastEnd + 0.15 - outSoFar);
if (lackVideo > 0.05) {
  const lastShot = path.join(tmp, 'final-hold.png');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', String(srcDur - 0.5), '-i', video,
    '-frames:v', '1', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1', lastShot], { stdio: 'pipe' });
  const holdOut = path.join(tmp, 'final-hold.mp4');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-loop', '1', '-i', lastShot,
    '-t', lackVideo.toFixed(3), '-vf', `fps=${FPS},setsar=1`, '-c:v', 'libx264',
    '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', holdOut], { stdio: 'pipe' });
  pieceFiles.push(holdOut);
  console.log(`  финальный кадр держится ещё ${lackVideo.toFixed(2)} с — чтобы реплика не оборвалась`);
}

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
// Раскладка: [портрет 0..START] + [новые фразы по карточкам] + [хвост после TO].
// Начало (0..START) и хвост (TO..конец) берутся из ИСХОДНИКА — там озвучка
// прежняя, но она к этим слайдам подходит. Внутри участка звук собирается
// ЗАНОВО: старые фразы удалены, поэтому нет ни запинок, ни повторов.
const inputs = ['-i', video]; // вход 1 — исходник (его звук: начало и хвост)
const f = [];
const IN = []; // индекс входа для видео/начала/хвоста

// вход 0 — собранное видео
// вход 1 — исходник (его звук нужен в начале)
// вход 2 — исходник (хвост) — читаем дважды, чтобы не тянуть общий фильтр
// Дорожка должна быть не короче последней реплики: иначе её срежет atrim
// на границе участка — из-за этого пропадал конец последней фразы.
// midLen — в координатах выхода (как и phraseAt), поэтому START здесь НЕ вычитаем:
// иначе дорожка получалась короче последней реплики ровно на длину заставки,
// и конец последней фразы срезало.
const speechNeed = phraseAt[phraseAt.length - 1] + phrases[phrases.length - 1].fit + 0.15;
const midLen = Math.max((START + regionNewLen) + (ATO - TO) - START, speechNeed);


const startAudio = Math.min(AFROM, START);

// начало: исходный звук до START (без новой озвучки — там её нет)
if (HEAD_SILENT) {
  // в заставке раньше звучал прежний диктор — теперь там тишина,
  // иначе получался дубль: «Попов…» дважды подряд
  f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${START.toFixed(3)},` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[ahead]`);
} else {
  f.push(`[1:a]atrim=0:${startAudio.toFixed(3)},asetpts=N/${SR}/TB,` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono,` +
    `apad=pad_len=${Math.ceil((START + 0.5) * SR)},atrim=0:${START.toFixed(3)}[ahead]`);
}

// середина: фразы по своим местам, всё остальное — тишина
const mid = [];
let cursor = 0;
let idx = 1;
phrases.forEach((ph, i) => {
  const at = phraseAt[i] - START;
  if (at > cursor + 0.001) {
    f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${(at - cursor).toFixed(3)},` +
      `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[m${idx}]`);
    mid.push(`[m${idx}]`);
    idx++;
  }
  const inputIdx = 2 + i; // 0 — видео, 1 — исходник, 2.. — фразы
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
if (midLen - START > cursor + 0.002) {
  f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${(midLen - START - cursor).toFixed(3)},` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[m${idx}]`);
  mid.push(`[m${idx}]`);
}
f.push(`${mid.join('')}concat=n=${mid.length}:v=0:a=1,` +
  `atrim=0:${(midLen - START).toFixed(3)}[amid]`);

// хвост: исходный звук после ATO — своя копия входа, чтобы atrim не конфликтовал
const TAIL_MUTE = rc.tailMute === true ? (rc.tailMuteDur ?? 0) : 0;
if (TAIL_MUTE > 0) {
  // В исходнике сразу после разреза ещё звучит хвост фразы, которую мы уже
  // сказали заново — это и есть «повтор озвучки». Плавное гашение не годится:
  // даже за секунду громкость падает всего на пару дБ, и остаток слышно.
  // Поэтому этот кусок заменяем ТИШИНОЙ, а дальше идёт настоящий новый текст.
  f.push(`anullsrc=r=${SR}:cl=mono,atrim=0:${TAIL_MUTE.toFixed(3)},` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[atailhead]`);
  f.push(`[1:a]atrim=${(ATO + (TO_TAIL - TO) + TAIL_MUTE).toFixed(3)},asetpts=N/${SR}/TB,` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[atailrest]`);
  f.push(`[atailhead][atailrest]concat=n=2:v=0:a=1[atail]`);
} else {
  f.push(`[1:a]atrim=${(ATO + (TO_TAIL - TO)).toFixed(3)},asetpts=N/${SR}/TB,` +
    `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[atail]`);
}
// собираем «базу»: начало + переделанный участок + хвост
// (у этого ffmpeg 2018 года только ОДИН фильтр concat в графе — поэтому всё
// многоэтапное собирается отдельными прогонами ниже, а не одной строкой)
f.push(`[ahead][amid][atail]concat=n=3:v=0:a=1,atrim=0:${totalOut.toFixed(3)}[abase]`);

// У этого ffmpeg (2018) в одной графе допустим только один concat, поэтому
// дальше собираем отдельными прогонами: база -> куски -> склейка.
const baseWav = path.join(tmp, 'base.wav');
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-i', outVideo, ...inputs,
    ...phrases.flatMap((ph) => ['-i', ph.file]),
    '-filter_complex', f.join(';'),
    '-map', '[abase]', '-c:a', 'pcm_s16le', baseWav],
  { stdio: 'pipe' },
);

// Титул после разреза («Значение вклада для современности») в исходнике озвучен
// старой фразой, которую мы заменяем. Ставим на его место новую реплику ровно
// по длине паузы — тогда и повтора нет, и тишины нет.
let audioIn = baseWav;
if (rc.titleAfter) {
  const ta = rc.titleAfter.at;
  const td = rc.titleAfter.dur;
  const A = path.join(tmp, 'a.wav');
  const B = path.join(tmp, 'b.wav');
  const C = path.join(tmp, 'c.wav');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', baseWav,
    '-t', ta.toFixed(3), '-c:a', 'pcm_s16le', A], { stdio: 'pipe' });
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', path.join(dir, rc.titleAfter.seg),
    '-af', `volume=${rc.titleAfter.gain ?? 0}dB,apad=pad_len=${Math.ceil(td * SR)},` +
      `atrim=0:${td.toFixed(3)},afade=t=out:st=${Math.max(0, td - 0.08).toFixed(2)}:d=0.08`,
    '-ar', String(SR), '-ac', '1', '-c:a', 'pcm_s16le', B], { stdio: 'pipe' });
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-ss', (ta + td).toFixed(3),
    '-i', baseWav, '-c:a', 'pcm_s16le', C], { stdio: 'pipe' });
  const lst = path.join(tmp, 'title_parts.txt');
  fs.writeFileSync(lst, [A, B, C].map((x) => `file '${x}'`).join('\n') + '\n');
  audioIn = path.join(tmp, 'afinal.wav');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0',
    '-i', lst, '-c:a', 'pcm_s16le', audioIn], { stdio: 'pipe' });
}

const out = path.join(ROOT, 'media/video', `${id}-retimed.mp4`);
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-i', outVideo, '-i', audioIn,
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-ar', String(SR), '-ac', '1',
    '-t', totalOut.toFixed(3), '-movflags', '+faststart', out],
  { stdio: 'pipe' },
);

fs.writeFileSync(cuesFile, JSON.stringify(newCues, null, 2) + '\n');
console.log(`\n  ✅ ${path.relative(ROOT, out)} — ${probe(out).toFixed(1)} с, ` +
  `${(fs.statSync(out).size / 1048576).toFixed(1)} МБ`);
