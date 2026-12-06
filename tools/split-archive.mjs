#!/usr/bin/env node
// Режет ZIP на части ≤25 МБ, чтобы залить в GitHub через браузер.
//   node tools/split-archive.mjs archive.zip [размер_части_МБ]
// Результат: archive.zip.001, archive.zip.002, … — кладите их куда удобно, импорт склеит.
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('Использование: node tools/split-archive.mjs <архив.zip> [размер части в МБ, по умолчанию 24]');
  process.exit(1);
}

const PART_MB = parseFloat(process.argv[3] || '24');
const PART = Math.floor(PART_MB * 1024 * 1024);
const size = fs.statSync(file).size;
const total = Math.ceil(size / PART);

if (size <= PART) {
  console.log(`Архив ${(size / 1024 / 1024).toFixed(1)} МБ — резать не нужно, влезает целиком.`);
  process.exit(0);
}

const fd = fs.openSync(file, 'r');
const buffer = Buffer.alloc(PART);
let offset = 0;
for (let i = 1; i <= total; i++) {
  const len = fs.readSync(fd, buffer, 0, PART, offset);
  const out = `${file}.${String(i).padStart(3, '0')}`;
  fs.writeFileSync(out, buffer.subarray(0, len));
  console.log(`  ${path.basename(out)} — ${(len / 1024 / 1024).toFixed(1)} МБ`);
  offset += len;
}
fs.closeSync(fd);
console.log(`\nГотово: ${total} частей. Заливайте по одной, имена не меняйте — импорт склеит их сам.`);
