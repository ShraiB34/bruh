#!/usr/bin/env node
// Генерирует демо-видео для карточек из ar.content.yml, у которых нет файла видео.
// Нужно только чтобы шаблон «завёлся» сразу: настоящие ролики вы просто положите в media/video/.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readConfig, ensureDir, exists } from './lib.mjs';
import { imageSize } from './media.mjs';

const W = 720;
const H = 1280;
const FPS = 24;
const SECONDS = 5;

let HME = null;
async function loadEncoder() {
  if (HME) return HME;
  try {
    HME = (await import('h264-mp4-encoder')).default || (await import('h264-mp4-encoder'));
  } catch {
    console.error('\n✖ Демо-видео требует пакет h264-mp4-encoder: npm install --no-save h264-mp4-encoder\n');
    process.exit(1);
  }
  return HME;
}

function hsl(h, s, l) {
  // h,s,l -> rgb 0..255
  s /= 100;
  l /= 100;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
}

function drawFrame(buf, t, hue) {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const dx = (x - W / 2) / W;
      const dy = (y - H / 2) / H;
      const r = Math.sqrt(dx * dx + dy * dy);
      const wave = Math.sin(r * 18 - t * 5) * 0.5 + 0.5;
      const [cr, cg, cb] = hsl((hue + wave * 40 + t * 8) % 360, 65, 30 + wave * 25);
      buf[i] = cr;
      buf[i + 1] = cg;
      buf[i + 2] = cb;
      buf[i + 3] = 255;
    }
  }
  // «бегущая» полоса, чтобы было видно, что видео играет
  const barY = Math.floor(((t * 0.35) % 1) * H);
  for (let y = barY; y < Math.min(H, barY + 24); y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      buf[i] = 255;
      buf[i + 1] = 255;
      buf[i + 2] = 255;
    }
  }
}

async function makeVideo(file, hue) {
  const enc = await HME.createH264MP4Encoder();
  enc.width = W;
  enc.height = H;
  enc.frameRate = FPS;
  enc.quantizationParameter = 28;
  enc.initialize();
  const buf = new Uint8Array(W * H * 4);
  for (let f = 0; f < FPS * SECONDS; f++) {
    drawFrame(buf, f / FPS, hue);
    enc.addFrameRgba(buf);
  }
  enc.finalize();
  const out = Buffer.from(enc.FS.readFile(enc.outputFilename));
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, out);
  return out.length;
}

async function main() {
  await loadEncoder();
  const { items } = readConfig();
  let count = 0;
  for (const [idx, it] of items.entries()) {
    if (!it.video) continue;
    const videoPath = path.join(ROOT, it.video);
    if (exists(videoPath)) continue;
    console.log(`🎬 ${it.video} …`);
    const bytes = await makeVideo(videoPath, (idx * 67) % 360);
    console.log(`   готово ${(bytes / 1024).toFixed(0)} КБ`);

    // постер — кадр из этого же клипа
    if (it.poster) {
      const posterPath = path.join(ROOT, it.poster);
      ensureDir(path.dirname(posterPath));
      const photoSize = it.photo && exists(path.join(ROOT, it.photo)) ? imageSize(path.join(ROOT, it.photo)) : null;
      const pw = photoSize?.width || W;
      const ph = photoSize?.height || H;
      const buf = new Uint8Array(pw * ph * 4);
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
          const i = (y * pw + x) * 4;
          const srcX = Math.min(W - 1, Math.floor((x / pw) * W));
          const srcY = Math.min(H - 1, Math.floor((y / ph) * H));
          const dx = (srcX - W / 2) / W;
          const dy = (srcY - H / 2) / H;
          const r = Math.sqrt(dx * dx + dy * dy);
          const wave = Math.sin(r * 18 - 1.2) * 0.5 + 0.5;
          const [cr, cg, cb] = hsl(((idx * 67) % 360 + wave * 40) % 360, 65, 30 + wave * 25);
          buf[i] = cr;
          buf[i + 1] = cg;
          buf[i + 2] = cb;
          buf[i + 3] = 255;
        }
      }
      await writeJpeg(posterPath, buf, pw, ph);
      console.log(`   постер ${it.poster}`);
    }
    count++;
  }
  if (!count) console.log('\nВсе видео уже есть — генерировать нечего.\n');
}

async function writeJpeg(file, rgba, width, height) {
  // @napi-rs/canvas есть в зависимостях сборки — рисуем кадр и сохраняем JPEG
  const { createCanvas } = await import('@napi-rs/canvas');
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  fs.writeFileSync(file, canvas.toBuffer('image/jpeg', 82));
}

main().catch((err) => {
  console.error('✖', err);
  process.exit(1);
});
