#!/usr/bin/env node
// Печать QR-кодов в консоль (удобно для наклеек и проверки) и сохранение в public/qr/.
//  node tools/make-qr.js            — все карточки
//  node tools/make-qr.js demo-1     — только одна
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, readConfig, itemUrl, ensureDir } from './lib.mjs';
import { qrMatrix, qrSvg } from './qr.mjs';

const { items, baseUrl } = readConfig();
const filter = process.argv[2];
const selected = filter ? items.filter((i) => i.id === filter) : items;

if (!selected.length) {
  console.error(`Карточка «${filter}» не найдена в ar.content.yml`);
  process.exit(1);
}

function printTerminal(url) {
  const rows = qrMatrix(url);
  const n = rows.length;
  const quiet = 2;
  const size = n + quiet * 2;
  // каждый модуль — два пробельных символа, чтобы код не «сплющивался» в консоли
  const line = (r) => {
    let out = '';
    for (let c = 0; c < size; c++) {
      const on = r >= quiet && r < quiet + n && c >= quiet && c < quiet + n && rows[r - quiet][c - quiet];
      out += on ? '  ' : '░░';
    }
    return out;
  };
  const border = '░'.repeat(size * 2);
  console.log('\n' + border);
  for (let r = 0; r < size; r++) console.log(line(r));
  console.log(border + '\n');
}

ensureDir(path.join(ROOT, 'public/qr'));
for (const it of selected) {
  const url = itemUrl(baseUrl, it.id);
  const svg = qrSvg(url, { size: 1024 });
  fs.writeFileSync(path.join(ROOT, 'public/qr', `${it.id}.svg`), svg);
  console.log(`\n🔗 ${it.title} → ${url}`);
  if (selected.length <= 3) printTerminal(url);
  console.log(`   файл: public/qr/${it.id}.svg`);
}
console.log('\nГотово.\n');
