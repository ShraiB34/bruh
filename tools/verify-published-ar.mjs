#!/usr/bin/env node
// Проверка готовых страниц после сборки: основные QR должны открывать
// ту же стабилизированную версию, которую согласовали в предпросмотре.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import jsQR from 'jsqr';
import { ROOT, readConfig, itemUrl } from './lib.mjs';
import { qrSvg } from './qr.mjs';

const { items, baseUrl } = readConfig();
const output = path.join(ROOT, 'public');
const data = JSON.parse(fs.readFileSync(path.join(output, 'data.json'), 'utf8'));
const viewer = fs.readFileSync(path.join(output, 'assets/ar-viewer.js'), 'utf8');
const versionFor = (file) => crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'assets', file))).digest('hex').slice(0, 10);
for (const name of ['ar-pose-stabilizer.js', 'ar-pose-stabilizer-locked.js', 'ar-pose-stabilizer-surface.js']) {
  const version = versionFor(name) + (name === 'ar-pose-stabilizer-surface.js' ? `-${versionFor('ar-pose-stabilizer-locked.js')}` : '');
  assert.ok(viewer.includes(`'./${name}?v=${version}'`), `${name}: браузер может загрузить старый модуль`);
}
const surfaceModule = fs.readFileSync(path.join(output, 'assets/ar-pose-stabilizer-surface.js'), 'utf8');
assert.ok(surfaceModule.includes(`'./ar-pose-stabilizer-locked.js?v=${versionFor('ar-pose-stabilizer-locked.js')}'`), 'зависимость пробной стабилизации не версионирована');
const htmlFor = (dir, id) => fs.readFileSync(path.join(output, dir, id, 'index.html'), 'utf8');
const configFor = (html) => {
  const match = html.match(/<script type="application\/json" id="ar-config">(.*?)<\/script>/s);
  assert.ok(match, 'AR-конфигурация отсутствует');
  return JSON.parse(match[1]);
};

assert.ok(items.length > 0, 'нет AR-карточек');
for (const item of items) {
  const html = htmlFor('ar', item.id);
  const config = configFor(html);
  const published = data.items.find((entry) => entry.id === item.id);
  assert.ok(published, `${item.id}: нет записи в data.json`);
  assert.equal(published.url, itemUrl(baseUrl, item.id), `${item.id}: изменился адрес QR`);
  assert.equal(published.ar, `ar/${item.id}/`);
  assert.equal(fs.readFileSync(path.join(output, 'qr', `${item.id}.svg`), 'utf8'), qrSvg(published.url, { size: 1024 }), `${item.id}: QR ведёт на другой адрес`);
  assert.equal(config.stabilizationPreview, true, `${item.id}: стабилизация не включена`);
  assert.equal(config.lockedPosePreview, undefined, `${item.id}: пробный вариант включён на основном QR`);
  assert.equal(config.surfacePosePreview, undefined, `${item.id}: экспериментальная плоскость включена на основном QR`);
  assert.equal(config.surfaceFillPreview, undefined, `${item.id}: пробное заполнение включено на основном QR`);
  assert.equal(config.presentation, 'flat', `${item.id}: видео не плоское`);
  assert.equal(config.audio, item.audio, `${item.id}: настройка звука изменилась`);
  assert.equal(config.muted, !item.audio, `${item.id}: неверный звук при старте`);
  const videoPath = path.join(output, item.video);
  assert.ok(fs.existsSync(videoPath), `${item.id}: нет видео`);
  const videoVersion = crypto.createHash('sha1').update(fs.readFileSync(videoPath)).digest('hex').slice(0, 10);
  assert.equal(config.video, `../../${item.video}?v=${videoVersion}`, `${item.id}: неверная версия видео`);
  assert.equal(config.music, '', `${item.id}: отдельная фоновая музыка включена и дублирует видео`);
  const targetFile = path.join(output, 'content/targets', `${item.id}.mind`);
  assert.ok(fs.existsSync(targetFile), `${item.id}: нет файла метки`);
  const targetVersion = crypto.createHash('sha1').update(fs.readFileSync(targetFile)).digest('hex').slice(0, 10);
  assert.equal(config.target, `../../content/targets/${item.id}.mind?v=${targetVersion}`, `${item.id}: неверная версия метки`);
  assert.equal(config.hasTarget, true, `${item.id}: нет метки`);
  const photoVersion = crypto.createHash('sha1').update(fs.readFileSync(path.join(output, item.photo))).digest('hex').slice(0, 10);
  assert.ok(html.includes(`src="../../${item.photo}?v=${photoVersion}"`), `${item.id}: неверная версия фото в подсказке`);
  assert.doesNotMatch(html, /<div id="ar-loading"/, `${item.id}: вернулась плашка ожидания`);
  assert.match(html, /id="ar-unmute" type="button" hidden>▶ Начать видео со звуком/, `${item.id}: нет запасной кнопки звука`);
  const previewPath = path.join(output, 'ar-test', item.id, 'index.html');
  if (fs.existsSync(previewPath)) assert.deepEqual(configFor(fs.readFileSync(previewPath, 'utf8')), config, `${item.id}: основная версия отличается от образца`);
  const lockedPath = path.join(output, 'ar-locked-test', item.id, 'index.html');
  if (fs.existsSync(lockedPath)) {
    const locked = configFor(fs.readFileSync(lockedPath, 'utf8'));
    assert.deepEqual(locked, { ...config, lockedPosePreview: true }, `${item.id}: экспериментальная версия изменила другие настройки`);
  }
  const surfacePath = path.join(output, 'ar-surface-test', item.id, 'index.html');
  if (fs.existsSync(surfacePath)) {
    const surface = configFor(fs.readFileSync(surfacePath, 'utf8'));
    assert.deepEqual(surface, { ...config, lockedPosePreview: true, surfacePosePreview: true, filterBeta: 200, fit: 'contain' }, `${item.id}: в экспериментальной версии изменены другие настройки`);
  }
  const fullPath = path.join(output, 'ar-full-poster-test', item.id, 'index.html');
  if (fs.existsSync(fullPath)) {
    const full = configFor(fs.readFileSync(fullPath, 'utf8'));
    assert.deepEqual(full, { ...config, lockedPosePreview: true, surfacePosePreview: true, surfaceFillPreview: true, filterBeta: 200, fit: 'contain' }, `${item.id}: в пробе заполнения изменены другие настройки`);
  }
  console.log(`  ✔ ${item.id}: AR, QR, метка, видео и настройки совпадают`);
}
// Архив отдаётся пользователю: проверяем состав и точное совпадение файлов.
const archive = unzipSync(fs.readFileSync(path.join(output, 'download/videos.zip')));
assert.equal(Object.keys(archive).length, items.length, 'неверное число файлов в архиве');
for (const [index, item] of items.entries()) {
  const name = `${String(index + 1).padStart(2, '0')}-${item.id}.mp4`;
  assert.ok(archive[name], `нет ${name} в архиве`);
  const digest = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest(archive[name]), digest(fs.readFileSync(path.join(output, item.video))), `${name} отличается от сайта`);
}
console.log('  ✔ архив содержит все актуальные видео без изменений');

// Декодируем реальные PNG из ZIP, чтобы проверить не только наличие файлов,
// но и читаемость каждого QR-кода и адрес, на который он ведёт.
const qrArchive = unzipSync(fs.readFileSync(path.join(output, 'qr/qr-codes-png.zip')));
assert.equal(Object.keys(qrArchive).length, items.length, 'неверное число PNG в архиве QR-кодов');
for (const [index, item] of items.entries()) {
  const name = `${String(index + 1).padStart(2, '0')}-${item.id}.png`;
  const png = qrArchive[name];
  assert.ok(png, `нет ${name} в архиве QR-кодов`);
  assert.deepEqual(Buffer.from(png), fs.readFileSync(path.join(output, 'qr', `${item.id}.png`)), `${name} отличается от PNG на сайте`);
  const image = await loadImage(Buffer.from(png));
  assert.equal(image.width, image.height, `${name}: изображение не квадратное`);
  assert.ok(image.width >= 800, `${name}: недостаточное разрешение`);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const decoded = jsQR(ctx.getImageData(0, 0, image.width, image.height).data, image.width, image.height);
  assert.equal(decoded?.data, itemUrl(baseUrl, item.id), `${name}: QR не читается или ведёт на неверный адрес`);
  console.log(`  ✔ ${name}: PNG ${image.width}×${image.height}, адрес QR прочитан`);
}
console.log('✅ Проверка опубликованных AR-страниц и архивов пройдена');
