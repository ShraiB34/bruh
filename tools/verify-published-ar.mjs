#!/usr/bin/env node
// Проверка готовых страниц после сборки: основные QR должны открывать
// ту же стабилизированную версию, которую согласовали в предпросмотре.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readConfig, itemUrl } from './lib.mjs';
import { qrSvg } from './qr.mjs';

const { items, baseUrl } = readConfig();
const output = path.join(ROOT, 'public');
const data = JSON.parse(fs.readFileSync(path.join(output, 'data.json'), 'utf8'));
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
  assert.equal(config.presentation, 'flat', `${item.id}: видео не плоское`);
  assert.equal(config.audio, item.audio, `${item.id}: настройка звука изменилась`);
  assert.equal(config.muted, !item.audio, `${item.id}: неверный звук при старте`);
  assert.equal(config.video, `../../${item.video}`);
  const targetFile = path.join(output, 'content/targets', `${item.id}.mind`);
  assert.ok(fs.existsSync(targetFile), `${item.id}: нет файла метки`);
  const targetVersion = crypto.createHash('sha1').update(fs.readFileSync(targetFile)).digest('hex').slice(0, 10);
  assert.equal(config.target, `../../content/targets/${item.id}.mind?v=${targetVersion}`, `${item.id}: неверная версия метки`);
  assert.equal(config.hasTarget, true, `${item.id}: нет метки`);
  assert.ok(fs.existsSync(path.join(output, item.video)), `${item.id}: нет видео`);
  const photoVersion = crypto.createHash('sha1').update(fs.readFileSync(path.join(output, item.photo))).digest('hex').slice(0, 10);
  assert.ok(html.includes(`src="../../${item.photo}?v=${photoVersion}"`), `${item.id}: неверная версия фото в подсказке`);
  assert.doesNotMatch(html, /<div id="ar-loading"/, `${item.id}: вернулась плашка ожидания`);
  assert.match(html, /id="ar-unmute" type="button" hidden>▶ Начать видео со звуком/, `${item.id}: нет запасной кнопки звука`);
  const previewPath = path.join(output, 'ar-test', item.id, 'index.html');
  if (fs.existsSync(previewPath)) assert.deepEqual(configFor(fs.readFileSync(previewPath, 'utf8')), config, `${item.id}: основная версия отличается от образца`);
  console.log(`  ✔ ${item.id}: AR, QR, метка, видео и настройки совпадают`);
}
console.log('✅ Проверка опубликованных AR-страниц пройдена');
