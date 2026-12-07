#!/usr/bin/env node
// Проверка контента перед публикацией: файлы, размеры, лимиты GitHub.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readConfig, exists, humanSize } from './lib.mjs';
import { imageSize, videoSize } from './media.mjs';

const LIMIT_FILE = 100 * 1024 * 1024; // жёсткий лимит GitHub на файл
const RECOMMENDED_VIDEO = 25 * 1024 * 1024; // для мобильного интернета
const RECOMMENDED_PHOTO = 2 * 1024 * 1024;

const { items, baseUrl, site } = readConfig();

let errors = 0;
let warnings = 0;

const error = (msg) => {
  errors++;
  console.log(`  ✖ ${msg}`);
};
const warn = (msg) => {
  warnings++;
  console.log(`  ⚠ ${msg}`);
};
const ok = (msg) => console.log(`  ✔ ${msg}`);

console.log(`\n🔎 Проверка AR-контента\n`);

if (!baseUrl) error('В ar.config.yml не задан site.baseUrl');
else ok(`site.baseUrl = ${baseUrl}`);

if (!['ar', 'page', 'auto'].includes(site.mode)) error(`mode = ${site.mode} (допустимо: ar, page, auto)`);
else ok(`mode = ${site.mode}`);

const seen = new Set();
let totalBytes = 0;

for (const it of items) {
  console.log(`\n• ${it.id}${it.title ? ` — ${it.title}` : ''}`);
  if (seen.has(it.id)) error(`id «${it.id}» повторяется`);
  seen.add(it.id);

  if (!it.photo) {
    error('не указан photo');
  } else {
    const p = path.join(ROOT, it.photo);
    if (!exists(p)) error(`нет файла фото: ${it.photo}`);
    else {
      const stat = fs.statSync(p);
      totalBytes += stat.size;
      const size = imageSize(p);
      if (!size) error(`не удалось прочитать размер фото: ${it.photo} (нужен JPEG или PNG)`);
      else {
        const aspect = size.width / size.height;
        if (size.width < 480 || size.height < 480) warn(`фото маленькое ${size.width}×${size.height} — лучше от 800 px`);
        if (aspect < 0.4 || aspect > 2.5) warn(`очень вытянутое фото ${size.width}×${size.height} — трекинг может «плыть»`);
        if (stat.size > RECOMMENDED_PHOTO) warn(`фото ${humanSize(stat.size)} — стоит сжать до ~1 МБ`);
        else ok(`фото ${size.width}×${size.height} · ${humanSize(stat.size)}`);
      }
    }
  }

  if (!it.video) {
    warn('не указан video — в AR будет только фото');
  } else {
    const v = path.join(ROOT, it.video);
    if (!exists(v)) error(`нет файла видео: ${it.video}`);
    else {
      const stat = fs.statSync(v);
      totalBytes += stat.size;
      if (stat.size > LIMIT_FILE) error(`видео ${humanSize(stat.size)} — GitHub не примет файл больше 100 МБ (нужен Git LFS)`);
      else if (stat.size > RECOMMENDED_VIDEO) warn(`видео ${humanSize(stat.size)} — тяжело для мобильного интернета, лучше < 25 МБ`);
      const size = videoSize(v);
      if (size) ok(`видео ${size.width}×${size.height} · ${humanSize(stat.size)}`);
      else {
        ok(`видео ${humanSize(stat.size)}`);
        warn('не удалось прочитать размеры видео (ожидался MP4/MOV H.264) — проверьте, что оно играет в Safari');
      }
    }
  }

  if (it.poster && !exists(path.join(ROOT, it.poster))) warn(`нет файла постера: ${it.poster} (не критично)`);

  if (it.hasTarget === false) warn('AR-метка ещё не собрана — выполните npm run build:targets');
}

// дубли фото
const photos = items.map((i) => i.photo).filter(Boolean);
const dupes = photos.filter((p, idx) => photos.indexOf(p) !== idx);
if (dupes.length) error(`одно и то же фото используется в нескольких карточках: ${[...new Set(dupes)].join(', ')}`);

// Проверка путей внутри JS-модулей: локальный import должен вести на существующий файл.
// Именно такая опечатка в пути когда-то дала «вечную загрузку камеры» на телефоне.
console.log('\n• код сайта (пути в import)');
const MODULES = [];
for (const dir of ['assets', 'vendor/mind-ar/dist']) {
  const abs = path.join(ROOT, dir);
  if (!exists(abs)) continue;
  for (const name of fs.readdirSync(abs)) {
    if (name.endsWith('.js')) MODULES.push(path.posix.join(dir, name));
  }
}
for (const file of MODULES) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
  for (const spec of new Set(specs)) {
    const target = path.resolve(path.dirname(path.join(ROOT, file)), spec);
    if (!exists(target)) error(`${file}: путь «${spec}» ведёт на несуществующий файл (${path.relative(ROOT, target)})`);
  }
}
if (!errors) ok(`импорты в ${MODULES.length} модулях разрешаются`);

console.log(`\n📊 Всего медиа: ${humanSize(totalBytes)}`);
if (totalBytes > 900 * 1024 * 1024) warn('репозиторий близок к рекомендуемому лимиту GitHub (~1 ГБ)');

console.log(`\n${errors ? '✖' : '✅'} Ошибок: ${errors}, предупреждений: ${warnings}\n`);
process.exit(errors ? 1 : 0);
