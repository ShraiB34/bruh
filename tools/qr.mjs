// Генерация QR-кодов (SVG/PNG-совместимые) через vendor/qrcode/qrcode.js
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { ROOT } from './lib.mjs';

let qrFactory = null;

function loadQr() {
  if (qrFactory) return qrFactory;
  const code = fs.readFileSync(path.join(ROOT, 'vendor/qrcode/qrcode.js'), 'utf8');
  const ctx = { module: { exports: {} }, exports: {} };
  vm.createContext(ctx);
  vm.runInContext(`${code}\n;globalThis.__qrcode = qrcode;`, ctx);
  qrFactory = ctx.__qrcode;
  return qrFactory;
}

/** Возвращает матрицу модулей QR-кода для текста. */
export function qrMatrix(text, ecc = 'M') {
  const qr = loadQr();
  const code = qr(0, ecc);
  code.addData(text);
  code.make();
  const n = code.getModuleCount();
  const rows = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(code.isDark(r, c) ? 1 : 0);
    rows.push(row);
  }
  return rows;
}

/** PNG для печати: целые пиксели, квадратные модули и белая тихая зона. */
export function qrPng(text, { moduleSize = 28, margin = 4, ecc = 'M' } = {}) {
  const rows = qrMatrix(text, ecc);
  const size = (rows.length + margin * 2) * moduleSize;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000000';
  rows.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) ctx.fillRect((c + margin) * moduleSize, (r + margin) * moduleSize, moduleSize, moduleSize);
  }));
  return canvas.toBuffer('image/png');
}

/** SVG с «тихой зоной», чёрными модулями и скруглением модулей (мягкий вид). */
export function qrSvg(text, { size = 512, margin = 4, ecc = 'M', rounded = true, dark = '#000000', light = '#ffffff' } = {}) {
  const rows = qrMatrix(text, ecc);
  const n = rows.length;
  const total = n + margin * 2;
  const unit = size / total;
  let modules = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!rows[r][c]) continue;
      const x = (c + margin) * unit;
      const y = (r + margin) * unit;
      if (rounded) {
        modules += `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${unit.toFixed(2)}" height="${unit.toFixed(2)}" rx="${(unit * 0.28).toFixed(2)}" fill="${dark}"/>`;
      } else {
        modules += `M${x.toFixed(2)} ${y.toFixed(2)}h${unit.toFixed(2)}v${unit.toFixed(2)}h${(-unit).toFixed(2)}z`;
      }
    }
  }
  const body = rounded ? modules : `<path d="${modules}" fill="${dark}"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect width="100%" height="100%" fill="${light}"/>
  ${body}
</svg>
`;
}

/** SVG-обложка для печати: QR + подпись. */
export function qrCardSvg({ url, title, width = 600 }) {
  const qrSize = width - 96;
  const rows = qrMatrix(url);
  const n = rows.length;
  const margin = 3;
  const unit = qrSize / (n + margin * 2);
  let modules = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!rows[r][c]) continue;
      modules += `<rect x="${(48 + (c + margin) * unit).toFixed(2)}" y="${(48 + (r + margin) * unit).toFixed(2)}" width="${unit.toFixed(2)}" height="${unit.toFixed(2)}" rx="${(unit * 0.28).toFixed(2)}"/>`;
    }
  }
  const safeTitle = String(title).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const height = width + 84;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#ffffff"/>
  <g fill="#000000">${modules}</g>
  <text x="${width / 2}" y="${width + 30}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="26" fill="#000000">${safeTitle}</text>
  <text x="${width / 2}" y="${width + 62}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="16" fill="#555555">Наведите камеру телефона</text>
</svg>
`;
}
