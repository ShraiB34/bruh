#!/usr/bin/env node
// Локальный сервер для проверки public/ на телефоне (камера требует HTTPS или localhost).
//  node tools/serve.js [--port 8080] [--host 0.0.0.0]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ROOT } from './lib.mjs';

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const PORT = parseInt(getArg('port', process.env.PORT || '8080'), 10);
const HOST = getArg('host', '0.0.0.0');
const ROOT_DIR = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mind': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.ico': 'image/x-icon',
};

if (!fs.existsSync(ROOT_DIR)) {
  console.error('Нет папки public/. Сначала выполните: npm run build');
  process.exit(1);
}

function resolveFile(urlPath) {
  let rel = decodeURIComponent(urlPath.split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  let file = path.join(ROOT_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) {
    // GitHub Pages: /ar/<id>/ отдаёт /ar/<id>/index.html; если нет — 404.html
    const fallback = path.join(ROOT_DIR, '404.html');
    return fs.existsSync(fallback) ? { file: fallback, status: 404 } : null;
  }
  return { file, status: 200 };
}

const server = http.createServer((req, res) => {
  const found = resolveFile(req.url || '/');
  if (!found) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const { file, status } = found;
  const stat = fs.statSync(file);
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': 'no-cache',
    'access-control-allow-origin': '*',
  };

  // Range-запросы нужны для перемотки видео в iOS Safari
  const range = req.headers.range;
  if (range && /\.(mp4|webm)$/i.test(file)) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10) || 0;
    const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${stat.size}`,
      'accept-ranges': 'bytes',
      'content-length': end - start + 1,
    });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }

  res.writeHead(status, { ...headers, 'content-length': stat.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`\n▶  Сайт: http://localhost:${PORT}/`);
  const nets = Object.values(os.networkInterfaces())
    .flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address);
  for (const ip of nets) console.log(`   В сети: http://${ip}:${PORT}/  (для камеры нужен HTTPS, localhost — исключение)`);
  console.log('   Ctrl+C — остановить\n');
});
