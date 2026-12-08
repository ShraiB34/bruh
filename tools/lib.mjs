import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseYaml } from './yaml.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readConfig() {
  const site = parseYaml(fs.readFileSync(path.join(ROOT, 'ar.config.yml'), 'utf8')) || {};
  const content = parseYaml(fs.readFileSync(path.join(ROOT, 'ar.content.yml'), 'utf8')) || {};
  const merged = { ...site, ...(site.site || {}) };
  // В CI адрес сайта вычисляется из репозитория, поэтому переименование
  // репозитория или перенос на свой домен не ломают ни ссылки, ни QR-коды.
  const rawBase = String(process.env.SITE_BASE_URL || merged.baseUrl || '');
  // домен нечувствителен к регистру, но для QR важна каждая буква — приводим хост к нижнему
  const baseUrl = rawBase
    .replace(/^(https?:\/\/)([^/]+)/i, (_, proto, host) => proto + host.toLowerCase())
    .replace(/\/+$/, '');
  const items = (content.items || []).filter(Boolean).map((it) => normalizeItem(it));
  return { site: merged, items, baseUrl };
}

const SAFE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function normalizeItem(it) {
  const id = String(it.id || '').trim();
  if (!SAFE_ID.test(id)) {
    throw new Error(`Некорректный id карточки: "${id}". Разрешены латиница, цифры, точка, дефис, подчёркивание.`);
  }
  return {
    id,
    title: it.title || id,
    caption: it.caption || '',
    photo: it.photo ? toPosix(it.photo) : '',
    video: it.video ? toPosix(it.video) : '',
    poster: it.poster ? toPosix(it.poster) : '',
    audio: it.audio === true,
    music: it.music ? toPosix(it.music) : '',
    musicVolume: typeof it.musicVolume === 'number' ? it.musicVolume : null,
    loop: it.loop === true,
    url: it.url || '',
    align: it.align || 'center',
    scale: typeof it.scale === 'number' ? it.scale : 1,
    muted: it.audio !== true,
  };
}

export function toPosix(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.?\//, '');
}

/** Ссылка, которую кодируем в QR: <baseUrl>/ar/<id>/ */
export function itemUrl(baseUrl, id) {
  return `${baseUrl}/ar/${encodeURIComponent(id)}/`;
}

/** Ссылка на AR-метку внутри сайта: /content/targets/<id>.mind */
export function targetHref(id) {
  return `content/targets/${id}.mind`;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function writeFileMaybe(file, content) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, content);
}

export function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

export function exists(p) {
  try { fs.accessSync(p); return true; } catch { return false; }
}

export function humanSize(bytes) {
  if (bytes > 1024 * 1024 * 1024) return (bytes / 1024 / 1024 / 1024).toFixed(1) + ' ГБ';
  if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' МБ';
  if (bytes > 1024) return (bytes / 1024).toFixed(0) + ' КБ';
  return bytes + ' Б';
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
