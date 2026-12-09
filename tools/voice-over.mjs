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
import { execFileSync, spawnSync } from 'node:child_process';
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

// Сколько тишины в конце файла. Синтез добавляет её по-разному (от 0.03 до 0.5 с),
// поэтому резать «на глазок» нельзя — на живом слове это слышно как обрыв.
// Тишина в НАЧАЛЕ файла — нужна, чтобы не включать паузу в замер громкости.
function silenceHead(file, dur) {
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.06', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const m = (r.stderr || '').match(/silence_end: ([0-9.]+)/);
  const first = (r.stderr || '').match(/silence_start: 0(\.0+)?\s/);
  if (!m || !first) return 0;
  const v = Number(m[1]);
  return v > dur * 0.5 ? 0 : v;
}

function silenceTail(file, dur) {
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.06', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const marks = [];
  const re = /silence_(start|end): ([0-9.]+)/g;
  let m;
  while ((m = re.exec(r.stderr || '')) !== null) marks.push({ type: m[1], t: Number(m[2]) });
  const lastEnd = [...marks].reverse().find((x) => x.type === 'end');
  if (!lastEnd) return 0; // тишины в конце нет — ничего не срезаем
  const tail = dur - lastEnd.t;
  // защита от ложных срабатываний: тишина не может занимать больше половины файла
  return tail > dur * 0.5 ? 0 : tail;
}

// Пиковая громкость файла. Синтез иногда отдаёт короткие фразы заметно тише
// остальных (до -15 дБ) — такие выравниваем по пику, иначе одна реплика
// звучит шёпотом на фоне других.
function peakLevel(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '/dev/null'], {
    encoding: 'utf8',
  });
  const m = (r.stderr || '').match(/max_volume: (-?[0-9.]+) dB/);
  return m ? Number(m[1]) : null;
}

// Средняя громкость речи. Выравнивать фразы по ПИКУ неправильно: у разных
// дублей разный запас между пиком и средним уровнем (у одной фразы пик -2,
// средняя -20, у другой пик -19, средняя -40). Если подтянуть пик к -2,
// вторая станет на 15 дБ тише — это слышно как «то громко, то тихо».
// Поэтому выравниваем по mean_volume, а пики потом ограничиваем.
// Меряем среднюю громкость ТОЛЬКО по речи: отрезаем тишину в начале и в
// конце. Если мерить по всему файлу, паузы занижают среднюю и выравнивание
// получается неточным (у короткого дубля пауза занимает больше половины).
function meanLevel(file, dur, lead = 0, tail = 0) {
  const start = Math.max(0, lead);
  const len = Math.max(0.15, dur - start - tail);
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-ss', String(start), '-t', String(len), '-i', file,
      '-af', 'volumedetect', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const m = (r.stderr || '').match(/mean_volume: (-?[0-9.]+) dB/);
  return m ? Number(m[1]) : null;
}

// Если видео нужно ускорить (videoSpeed), длина и все тайминги считаются
// по ускоренной версии. Это нужно, когда речь короче видео и хочется
// убрать длинные паузы, не добавляя лишнего текста.
const rawVideoDur = probe(video);
const videoSpeed = Number(cfg.videoSpeed || 1);
const videoDur = rawVideoDur / videoSpeed;
const gap = cfg.gap ?? 0.35;
const items = cfg.cues.map((c) => {
  const file = path.join(dir, c.seg);
  if (!exists(file)) {
    console.error(`Нет файла фразы: ${c.seg}`);
    process.exit(1);
  }
  const d = probe(file);
  const peak = peakLevel(file);
  const tailSil = silenceTail(file, d);
  const leadSil = silenceHead(file, d);
  const mean = meanLevel(file, d, leadSil, tailSil);
  // ГЛАВНОЕ: выравниваем по средней громкости речи (-19 дБ), а не по пику.
  // Так все фразы звучат одинаково громко независимо от запаса до пика.
  const targetMean = -19;
  let gain = mean === null ? 0 : targetMean - mean;
  // не поднимаем больше +20 дБ и не глушим
  gain = Math.min(20, Math.max(-12, gain));
  // и следим, чтобы пик после усиления не вылез выше -0.5 дБ (иначе клиппинг)
  if (peak !== null) gain = Math.min(gain, -0.5 - peak);
  gain = Math.round(gain * 10) / 10;
  return { ...c, file, dur: d, tail: tailSil, lead: leadSil, peak, mean, gain };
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

// Проверяем, влезает ли фраза в свой слайд.
// Речь = файл минус измеренная тишина в начале и в конце.
let problems = 0;
const tooLong = [];
const plan = items.map((it, i) => {
  const lead = it.lead ?? 0;
  const speech = Math.max(0.2, it.dur - lead - it.tail);
  const startAt = it.at;
  const nextAt = items[i + 1]?.at ?? videoDur;
  const window = nextAt - startAt;
  // оставляем 0.12 с воздуха перед следующим слайдом
  const room = Math.max(0.2, window - 0.12);
  // ВАЖНО: темп считается по окну ВСЕГДА, даже если фраза короне окна.
  // Раньше здесь стоял Math.max(1, ...): если речь была длиннее окна, темп
  // оставался 1.0, блок растягивался под фразу и ВЕСЬ ТАЙМЛАЙН СЪЕЗЖАЛ —
  // именно поэтому слова переставали совпадать с субтитрами.
  // atempo в старом ffmpeg принимает только 0.5-100
  // tempoLock — ЕДИНЫЙ темп для всех фраз. Разный темп на разных фразах
  // слышен как «то быстро, то медленно» и режет уши, поэтому обычно
  // ставим tempoLock: 1.0 и подгоняем сетку, а не скорость.
  const tempo = cfg.tempoLock
    ? Math.min(2.0, Math.max(0.5, cfg.tempoLock))
    : Math.min(2.0, Math.max(0.5, speech / room));
  if (cfg.tempoLock && speech > room + 0.05) tooLong.push({ seg: it.seg, over: speech - room });
  if (tempo > 1.35) problems += 1;
  return { ...it, lead, speech, startAt, window, room, tempo };
});

plan.forEach((p) => {
  console.log(
    `  ${p.seg}  ${p.startAt.toFixed(1)}s + ${p.speech.toFixed(1)}s ` +
      `(окно ${p.window.toFixed(1)}s, темп ×${p.tempo.toFixed(2)}` +
      `${p.gain > 0.5 ? `, громче +${p.gain.toFixed(1)} dB` : ''})${p.tempo > 1.3 ? '  ⚠ быстро' : ''}`,
  );
});
if (problems) {
  console.log(`  ⚠ фраз, которые не влезают без ускорения: ${problems} — лучше сократить текст`);
}
if (tooLong.length) {
  tooLong.forEach((t) => console.log(`  ⚠ ${t.seg} длиннее своего окна на ${t.over.toFixed(2)}с — сократить текст`));
  console.log('  ⚠ при едином темпе так нельзя: фраза обрежется. Сократите текст.');
}

// Блок на каждую фразу: речь (с темпом) + тишина, всего ровно до начала следующей.
// Важно 1: в ffmpeg 2018 года apad умеет только pad_len/whole_len В СЭМПЛАХ (не pad_dur).
// Важно 2: тишина в конце файла измеряется, а не срезается фиксированно — иначе
//          обрезается последний слог (именно эта ошибка и была слышна).
const SR = 44100;
const parts = [];
const seqLabels = [];
plan.forEach((p, i) => {
  // Сколько звука реально есть в файле после обрезки тишины и ускорения.
  const real = Math.max(0.05, Math.min(p.speech / p.tempo, p.room));
  // Последняя фраза не должна упираться в самый конец: иначе её последний слог
  // висит на границе и звучит как обрыв. Оставляем 0.4 с воздуха.
  const isLast = i === plan.length - 1;
  // Блок ВСЕГДА равен окну до следующей фразы — иначе съезжает весь таймлайн.
  // Для последней фразы блок тянем до конца видео (в конце будет тишина).
  const blockLen = p.window + (isLast ? Math.max(0, videoDur - (p.startAt + p.window)) : 0);
  // afade на 25 мс убирает щелчок, если atrim всё-таки пришёлся на звук.
  const fadeAt = Math.max(0, real - 0.025);
  // apad pad_len — запас в сэмплах заведомо больше нужного;
  // финальную длину задаёт atrim=0:blockLen, поэтому блок ВСЕГДА равен окну.
  // (Раньше здесь считалась разница blockLen-речь, и если речь была короче
  //  окна, блок получался короче — звуковая дорожка «сжималась» и обрывалась.)
  const padSamples = Math.ceil(blockLen * SR) + SR;
  parts.push(
    `[${i + 1}:a]volume=${p.gain.toFixed(2)}dB,` +
      `atrim=start=${p.lead.toFixed(3)},asetpts=N/SR/TB,` +
      `atempo=${p.tempo.toFixed(4)},aresample=${SR},` +
      `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono,` +
      `atrim=0:${real.toFixed(3)},afade=t=out:st=${fadeAt.toFixed(3)}:d=0.025,` +
      `apad=pad_len=${padSamples},atrim=0:${blockLen.toFixed(3)}[s${i}]`,
  );
  seqLabels.push(`[s${i}]`);
});

// Входы: видео первым, дальше фразы по порядку (поток i+1 = фраза i).
const inputs = ['-i', video];
plan.forEach((it) => inputs.push('-i', it.file));

// Тишина до первой фразы, чтобы голос начался ровно на своём слайде.
const leadFile = path.join(dir, '.lead.wav');
const firstAt = plan[0].startAt;
let filter;
if (firstAt > 0.05) {
  execFileSync(ffmpeg, [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `anullsrc=r=${SR}:cl=mono`,
    '-t', firstAt.toFixed(3),
    '-c:a', 'pcm_s16le',
    leadFile,
  ]);
  inputs.push('-i', leadFile);
  const leadIdx = plan.length + 1;
  filter =
    `[${leadIdx}:a]aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=mono[l0];` +
    parts.join(';') +
    `;[l0]${seqLabels.join('')}concat=n=${seqLabels.length + 1}:v=0:a=1[aout]`;
} else {
  filter = parts.join(';') + `;${seqLabels.join('')}concat=n=${seqLabels.length}:v=0:a=1[aout]`;
}

console.log('  собираю…');
try {
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-loglevel', 'error',
      ...inputs,
      '-map', '[aout]',
      // videoSpeed работает в ОБЕ стороны: >1 ускоряет, <1 замедляет.
      // Замедление нужно, когда субтитры набираются медленно и текст
      // не успевает поместиться в свою карточку.
      ...(Math.abs(videoSpeed - 1) > 0.001
        ? ['-filter_complex', filter + `;[0:v]setpts=PTS/${videoSpeed.toFixed(4)}[vout]`, '-map', '[vout]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '23']
        : ['-filter_complex', filter, '-map', '0:v', '-c:v', 'copy']),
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
  if (exists(leadFile)) fs.unlinkSync(leadFile);
}

const size = (fs.statSync(out).size / 1024 / 1024).toFixed(1);
console.log(`\n✅ ${path.relative(ROOT, out)} — ${probe(out).toFixed(1)} с, ${size} МБ`);

if (replace) {
  fs.copyFileSync(out, video);
  fs.unlinkSync(out);
  console.log(`   заменено: media/video/${id}.mp4`);
}
