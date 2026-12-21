#!/usr/bin/env node
// Образец: музыка внутри копии ролика, основное видео не перезаписывается.
// node tools/embed-music-preview.mjs bonch media/video/bonch-retimed.mp4
// Указывайте только исходник без музыки, чтобы не наложить фон дважды.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ROOT } from './lib.mjs';

const id = process.argv[2];
const sourceArg = process.argv[3];
if (!id || !/^[a-z0-9-]+$/.test(id) || !sourceArg) {
  throw new Error('Укажите id и исходное видео БЕЗ музыки, например bonch media/video/bonch-retimed.mp4');
}
const ffmpeg = process.env.FFMPEG || path.join(ROOT, 'node_modules/@ffmpeg-installer/linux-x64/ffmpeg');
const video = path.resolve(ROOT, sourceArg);
const music = path.join(ROOT, 'media/music/telegraph-am.mp3');
const out = path.join(ROOT, 'media/video', `${id}-music-preview.mp4`);
if (video === path.join(ROOT, 'media/video', `${id}.mp4`) || video === out) {
  throw new Error('Основной ролик и образец уже содержат музыку. Укажите исходник без неё.');
}

function probe(file) {
  if (!fs.existsSync(file)) throw new Error(`Нет файла: ${file}`);
  const result = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const text = result.stderr || '';
  const m = text.match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  if (!m || !text.includes('Audio:')) throw new Error(`Не удалось прочитать звук и длительность: ${file}`);
  return { seconds: 3600 * Number(m[1]) + 60 * Number(m[2]) + Number(m[3]), text };
}

const source = probe(video);
const background = probe(music);
if (!/Audio:[^\n]*\bmono\b/.test(source.text)) throw new Error('Этот сборщик образца рассчитан только на моно-видео');
if (background.seconds < source.seconds + 0.1) throw new Error('Музыка короче видео: нужен отдельный план бесшовного повтора');
const fade = Math.min(1.5, source.seconds / 3);
const fadeOut = Math.max(0, source.seconds - fade);
// Сохраняем соотношение музыки и речи как на сайте (0.07). Общий уровень
// 0.92 оставляет запас по пикам. Старый amix делит на 2; volume=2 это компенсирует.
const filters = [
  '[0:a]aresample=44100,volume=0.92[voice]',
  `[1:a]aresample=44100,volume=0.0644,afade=t=in:st=0:d=${fade.toFixed(3)},afade=t=out:st=${fadeOut.toFixed(3)}:d=${fade.toFixed(3)}[music]`,
  // У некоторых MP4 звук длиннее видеоряда. Не обрезаем его по последнему
  // видеокадру: микшируем и ограничиваем точной длительностью исходного файла.
  `[voice][music]amix=inputs=2:duration=longest:dropout_transition=0,volume=2,atrim=duration=${source.seconds.toFixed(3)}[mix]`,
].join(';');
execFileSync(ffmpeg, [
  '-y', '-hide_banner', '-loglevel', 'warning', '-i', video, '-i', music,
  '-filter_complex', filters, '-map', '0:v:0', '-map', '[mix]', '-c:v', 'copy',
  '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '1', '-movflags', '+faststart', out,
], { stdio: 'inherit' });

const result = probe(out);
if (Math.abs(result.seconds - source.seconds) > 0.03) throw new Error('Длительность образца отличается от исходного ролика');
function videoHash(file) {
  return execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:v:0', '-c:v', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).trim();
}
if (videoHash(out) !== videoHash(video)) throw new Error('Видеоряд отличается от исходного — не публикуйте образец');
console.log(`✅ ${path.relative(ROOT, out)}: ${result.seconds.toFixed(2)} с, видеоряд без изменений`);
