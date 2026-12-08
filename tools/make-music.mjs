#!/usr/bin/env node
// Генератор фоновой музыки для AR-карточек.
//  node tools/make-music.mjs            — все варианты в media/music/
//  node tools/make-music.mjs --loop 95  — сделать один длинный бесшовный трек
//
// Музыка синтезируется программно (аддитивный синтез + реверберация Шрёдера):
// никаких скачанных файлов, никаких вопросов с авторскими правами.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, ensureDir } from './lib.mjs';

const SR = 44100;

/* ─────────── базовые инструменты ─────────── */

/** Мягкое «пианино»: гармоники + экспоненциальное затухание + лёгкая расстройка. */
function piano(buf, startSec, freq, durSec, gain = 1, { hammer = 0.0 } = {}) {
  const start = Math.floor(startSec * SR);
  const len = Math.floor(durSec * SR);
  const harmonics = [
    [1, 1.0],
    [2, 0.42],
    [3, 0.19],
    [4, 0.10],
    [5, 0.051],
    [6, 0.026],
  ];
  for (let i = 0; i < len; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / SR;
    // атака 6 мс, затем спад; высокие гармоники гаснут быстрее — так «теплее»
    const attack = Math.min(1, t / 0.006);
    let s = 0;
    for (const [mult, amp] of harmonics) {
      const decay = Math.exp(-t * (1.15 + mult * 0.55));
      const phase = 2 * Math.PI * freq * mult * t;
      s += amp * decay * Math.sin(phase);
    }
    // «мягкий молоточек» — короткий шумовой призвук в самом начале
    if (hammer && t < 0.02) s += hammer * (Math.random() * 2 - 1) * Math.exp(-t * 220);
    buf[idx] += s * attack * gain * 0.22;
  }
}

/** Тёплый пэд: несколько расстроенных синусов с медленной атакой. */
function pad(buf, startSec, freq, durSec, gain = 1) {
  const start = Math.floor(startSec * SR);
  const len = Math.floor(durSec * SR);
  const voices = [-0.004, 0, 0.0045];
  for (let i = 0; i < len; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / SR;
    const attack = Math.min(1, t / 1.6);
    const release = Math.min(1, (durSec - t) / 1.9);
    const env = Math.max(0, Math.min(attack, release));
    // лёгкое «дыхание» громкости
    const breathe = 0.82 + 0.18 * Math.sin(2 * Math.PI * 0.11 * t);
    let s = 0;
    for (const d of voices) {
      s += Math.sin(2 * Math.PI * freq * (1 + d) * t) * 0.5;
      s += Math.sin(2 * Math.PI * freq * 2 * (1 + d) * t) * 0.13;
    }
    buf[idx] += s * env * breathe * gain * 0.1;
  }
}

/** Колокольчик — для мотива «телеграф/радио». */
function bell(buf, startSec, freq, gain = 1) {
  const start = Math.floor(startSec * SR);
  const len = Math.floor(2.4 * SR);
  const partials = [
    [1, 1],
    [2.0, 0.5],
    [2.76, 0.28],
    [5.4, 0.12],
    [8.9, 0.05],
  ];
  for (let i = 0; i < len; i++) {
    const idx = start + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / SR;
    const env = Math.exp(-t * 1.9);
    let s = 0;
    for (const [mult, amp] of partials) s += amp * Math.sin(2 * Math.PI * freq * mult * t) * Math.exp(-t * (1.6 + mult * 0.5));
    buf[idx] += s * env * gain * 0.1;
  }
}

/* ─────────── реверберация (Шрёдер) ─────────── */

function reverb(buf, { mix = 0.34, room = 1 } = {}) {
  const combs = [1557, 1617, 1491, 1422].map((d) => Math.round(d * room));
  const allpasses = [225, 556].map((d) => Math.round(d * room));
  const out = new Float32Array(buf.length);
  const acc = new Float32Array(buf.length);

  for (const delay of combs) {
    const line = new Float32Array(delay);
    let p = 0;
    for (let i = 0; i < buf.length; i++) {
      const y = line[p];
      line[p] = buf[i] + y * 0.77;
      acc[i] += y * 0.25;
      p = (p + 1) % delay;
    }
  }
  for (const delay of allpasses) {
    const line = new Float32Array(delay);
    let p = 0;
    for (let i = 0; i < acc.length; i++) {
      const bufOut = line[p];
      const y = -acc[i] + bufOut;
      line[p] = acc[i] + bufOut * 0.5;
      acc[i] = y;
      p = (p + 1) % delay;
    }
  }
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] * (1 - mix) + acc[i] * mix;
  return out;
}

/** Бесшовная петля: хвост реверба заворачиваем в начало. */
function makeSeamless(buf, tailSec = 3) {
  const n = Math.floor(tailSec * SR);
  for (let i = 0; i < n; i++) buf[i] += buf[buf.length - n + i];
  return buf.slice(0, buf.length - n);
}

function softClip(buf, drive = 1.0) {
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i] * drive;
    buf[i] = Math.tanh(x * 1.25) / Math.tanh(1.25);
  }
  return buf;
}

function normalize(buf, peak = 0.72) {
  let max = 0;
  for (const v of buf) max = Math.max(max, Math.abs(v));
  if (max < 1e-9) return buf;
  const k = peak / max;
  for (let i = 0; i < buf.length; i++) buf[i] *= k;
  return buf;
}

function writeWav(file, buf) {
  const n = buf.length;
  const data = Buffer.alloc(44 + n * 2);
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + n * 2, 4);
  data.write('WAVE', 8);
  data.write('fmt ', 12);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(SR, 24);
  data.writeUInt32LE(SR * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, buf[i]));
    data.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, data);
}

const noteFreq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

/* ─────────── музыкальные варианты ─────────── */

// Аккорды: [бас, [ноты арпеджио]]
const CH = {
  Am: [45, [57, 60, 64, 69]],
  F: [41, [53, 57, 60, 65]],
  C: [48, [55, 60, 64, 67]],
  G: [43, [55, 59, 62, 67]],
  Em: [40, [52, 55, 59, 64]],
  Dm: [38, [50, 53, 57, 62]],
  Bb: [46, [53, 58, 62, 65]],
};

/** Вариант A — «Тихий телеграф»: мягкое пианино, 4/4, 60 BPM, Am–F–C–G. */
function variantTelegraph(bars = 8) {
  const bpm = 60;
  const beat = 60 / bpm;
  const total = bars * 4 * beat + 3;
  const buf = new Float32Array(Math.floor(total * SR));
  const prog = ['Am', 'F', 'C', 'G'];

  for (let b = 0; b < bars; b++) {
    const [root, notes] = CH[prog[b % prog.length]];
    const t0 = b * 4 * beat;
    pad(buf, t0, noteFreq(root), 4 * beat + 2.2, 0.9);
    const pattern = [0, 2, 1, 3, 2, 1, 3, 2];
    pattern.forEach((idx, k) => {
      const t = t0 + k * beat * 0.5;
      piano(buf, t, noteFreq(notes[idx]), 3.4, 0.62 - k * 0.03, { hammer: 0.012 });
    });
  }
  // «телеграфный» колокольчик в конце каждой второй фразы
  for (let b = 1; b < bars; b += 2) bell(buf, b * 4 * beat - beat * 0.5, noteFreq(81), 0.5);
  return buf;
}

/** Вариант B — «Эфир»: тёплый пэд без ритма, Dm–Bb–F–C. */
function variantEther(bars = 8) {
  const beat = 1.15;
  const total = bars * 4 * beat + 3;
  const buf = new Float32Array(Math.floor(total * SR));
  const prog = ['Dm', 'Bb', 'F', 'C'];

  for (let b = 0; b < bars; b++) {
    const [root, notes] = CH[prog[b % prog.length]];
    const t0 = b * 4 * beat;
    pad(buf, t0, noteFreq(root), 4 * beat + 3.2, 1.0);
    notes.forEach((m, i) => pad(buf, t0 + i * 0.45, noteFreq(m), 4 * beat + 1.6, 0.42));
    // редкие «капли» высоко
    if (b % 2 === 0) piano(buf, t0 + 2 * beat, noteFreq(notes[3] + 12), 3.6, 0.3);
  }
  return buf;
}

/** Вариант C — «Старый вальс»: 3/4, пиццикато-щипки, Am–Em–F–C. */
function variantWaltz(bars = 8) {
  const beat = 0.85;
  const total = bars * 3 * beat + 3;
  const buf = new Float32Array(Math.floor(total * SR));
  const prog = ['Am', 'Em', 'F', 'C'];

  for (let b = 0; b < bars; b++) {
    const [root, notes] = CH[prog[b % prog.length]];
    const t0 = b * 3 * beat;
    pad(buf, t0, noteFreq(root), 3 * beat + 2.0, 0.72);
    piano(buf, t0, noteFreq(root), 2.6, 0.7);
    // «раз-два-три»: аккорд на второй и третьей доле
    for (const k of [1, 2]) {
      notes.slice(1).forEach((m, i) => piano(buf, t0 + k * beat + i * 0.028, noteFreq(m), 1.9, 0.3));
    }
    // мелодия сверху через фразу
    if (b % 2 === 1) {
      piano(buf, t0 + beat, noteFreq(notes[3] + 12), 2.4, 0.34);
      piano(buf, t0 + 2 * beat, noteFreq(notes[2] + 12), 2.6, 0.28);
    }
  }
  return buf;
}

const VARIANTS = {
  telegraph: { make: variantTelegraph, title: 'Тихий телеграф' },
  ether: { make: variantEther, title: 'Эфир' },
  waltz: { make: variantWaltz, title: 'Старый вальс' },
};

/* ─────────── сборка ─────────── */

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const outDir = path.join(ROOT, 'media/music');
ensureDir(outDir);

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ffmpeg = (() => {
  try {
    return require('@ffmpeg-installer/ffmpeg').path;
  } catch {
    return 'ffmpeg';
  }
})();

// Петля для сайта: длинная (2+ минуты), чтобы не надоедала и не обрывалась на видео.
// Имя совпадает с тональностью: телеграф — ля минор, поэтому telegraph-am.mp3.
const loopBars = args.includes('--bars') ? Number(args[args.indexOf('--bars') + 1]) : null;

const SITE_LOOPS = {
  telegraph: { make: variantTelegraph, title: 'Тихий телеграф', file: 'telegraph-am.mp3', bars: 40 },
};

for (const [key, { make, title, file, bars }] of Object.entries(SITE_LOOPS)) {
  if (only && only !== key) continue;
  process.stdout.write(`♪ ${title} — петля для сайта … `);
  let buf = make(loopBars || bars);
  buf = reverb(buf, { mix: 0.36, room: 1.0 });
  buf = makeSeamless(buf, 3);
  buf = softClip(buf, 1.05);
  buf = normalize(buf, 0.7);
  const wav = path.join(outDir, `${key}-loop.wav`);
  writeWav(wav, buf);
  const mp3 = path.join(outDir, file);
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', mp3]);
  fs.unlinkSync(wav);
  const secs = buf.length / SR;
  const kb = fs.statSync(mp3).size / 1024;
  console.log(`${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, '0')} · ${kb.toFixed(0)} КБ`);
}

for (const [key, { make, title }] of Object.entries(VARIANTS)) {
  if (only && only !== key) continue;
  if (args.includes('--site-only')) break;
  process.stdout.write(`♪ ${title} (эскиз) … `);
  let buf = make(8);
  buf = reverb(buf, { mix: 0.36, room: 1.0 });
  buf = makeSeamless(buf, 3);
  buf = softClip(buf, 1.05);
  buf = normalize(buf, 0.7);
  const wav = path.join(outDir, `${key}.wav`);
  writeWav(wav, buf);
  const mp3 = path.join(outDir, `${key}.mp3`);
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '160k', '-ar', '44100', mp3]);
  fs.unlinkSync(wav);
  const secs = (buf.length / SR).toFixed(1);
  console.log(`${secs} с · ${(fs.statSync(mp3).size / 1024).toFixed(0)} КБ`);
}
