#!/usr/bin/env node
// Сборка сайта: генерирует HTML-страницы из ar.content.yml.
//  node tools/build.mjs             — страницы, QR, AR-метки, копирование файлов
//  node tools/build.mjs --targets   — только AR-метки (content/targets/*.mind)
//  node tools/build.mjs --no-targets — всё, кроме меток (быстро, для правки текстов)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { Zip, ZipPassThrough, zipSync } from 'fflate';
import { ROOT, readConfig, itemUrl, ensureDir, copyFile, exists, humanSize, escapeHtml } from './lib.mjs';
import { imageSize, videoSize, hasAudibleTrack } from './media.mjs';
import { qrSvg, qrPng } from './qr.mjs';
import { buildTarget } from './build-target.mjs';

const args = process.argv.slice(2);
const onlyTargets = args.includes('--targets');
const noTargets = args.includes('--no-targets');

const { site, items, baseUrl } = readConfig();
const siteTitle = site.site_title || 'AR-галерея';
const brand = site.brand || 'AR';
const accent = site.accent || '#ff6a3d';
const mode = ['ar', 'page', 'auto'].includes(site.mode) ? site.mode : 'auto';
const publicDir = path.join(ROOT, 'public');

if (!baseUrl) {
  console.error('\n✖ В ar.config.yml не задан site.baseUrl — некуда вести QR-коды.\n');
  process.exit(1);
}

function hashFile(file) {
  try {
    return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
  } catch {
    return 'dev';
  }
}

const moduleVersion = (name) => hashFile(path.join(ROOT, 'assets', name)) +
  (name === 'ar-pose-stabilizer-surface.js' ? `-${hashFile(path.join(ROOT, 'assets/ar-pose-stabilizer-locked.js'))}` : '');

const ASSET_VERSION = ['assets/ar.css', 'assets/ar-viewer.js', 'assets/ar-pose-stabilizer.js', 'assets/ar-pose-stabilizer-locked.js', 'assets/ar-pose-stabilizer-surface.js', 'assets/app.js', 'assets/compile.js']
  .map((f) => hashFile(path.join(ROOT, f)))
  .join('-');

/** Префикс до корня сайта из текущей страницы: '', '../', '../../'. */
const P = (depth) => (depth > 0 ? '../'.repeat(depth) + '' : '');

function head({ depth = 0, title, description = '', extra = '' }) {
  const p = P(depth);
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0d0f12">
  <title>${escapeHtml(title)}</title>
  ${description ? `<meta name="description" content="${escapeHtml(description)}">` : ''}
  <link rel="icon" href="${p}assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="${p}assets/ar.css?v=${ASSET_VERSION}">
  <style>:root{--accent:${escapeHtml(accent)}}</style>
  ${extra}
</head>`;
}

function topbar(depth, active = '') {
  const p = P(depth);
  return `<header class="topbar">
  <div class="wrap topbar-inner">
    <a class="brand" href="${p || './'}">
      <span class="brand-mark">${escapeHtml(brand)}</span>
      <span>${escapeHtml(siteTitle)}<small>AR-контент на GitHub Pages</small></span>
    </a>
    <nav class="row" style="gap:8px">
      <a class="btn btn-ghost" href="${p}qr/" ${active === 'qr' ? 'aria-current="page"' : ''}>QR-коды</a>
      <a class="btn btn-ghost" href="${p}make/" ${active === 'make' ? 'aria-current="page"' : ''}>Добавить фото</a>
      <a class="btn btn-ghost" href="${p}music/" ${active === 'music' ? 'aria-current="page"' : ''}>Музыка</a>
    </nav>
  </div>
</header>`;
}

function footer(depth) {
  const host = baseUrl.replace(/^https?:\/\//, '');
  return `<footer class="wrap">
  <span>${escapeHtml(siteTitle)} · <a href="https://github.com/ShraiB34/bruh">репозиторий</a></span>
  <span class="mono">${escapeHtml(host)}</span>
</footer>`;
}

function writeJsonData() {
  const payload = {
    site: { title: siteTitle, brand, accent, baseUrl, mode },
    items: items.map((it) => ({
      id: it.id,
      title: it.title,
      caption: it.caption,
      photo: it.photo,
      video: it.video,
      poster: it.poster,
      url: itemUrl(baseUrl, it.id),
      ar: `ar/${it.id}/`,
      page: `c/${it.id}/`,
    })),
  };
  const js = `// сгенерировано tools/build.mjs — не редактировать вручную\nwindow.AR_DATA = ${JSON.stringify(payload, null, 2)};\n`;
  fs.writeFileSync(path.join(publicDir, 'data.js'), js);
  fs.writeFileSync(path.join(publicDir, 'data.json'), JSON.stringify(payload, null, 2));
}

function indexPage() {
  const depth = 0;
  const cards = items
    .map(
      (it) => `<article class="card">
        <a class="card-thumb" href="ar/${it.id}/" style="background-image:url('${escapeHtml(it.poster || it.photo)}')">
          <span class="tag">AR</span>
        </a>
        <div class="card-body">
          <h3>${escapeHtml(it.title)}</h3>
          ${it.caption ? `<p>${escapeHtml(it.caption)}</p>` : ''}
          <div class="card-actions">
            <a class="btn btn-accent" href="ar/${it.id}/">Открыть AR</a>
            <a class="btn btn-ghost" href="c/${it.id}/">Видео</a>
          </div>
        </div>
      </article>`,
    )
    .join('\n');

  return `${head({ depth, title: siteTitle, description: 'AR-контент: наведите камеру на фото и увидите видео.' })}
<body>
${topbar(depth)}
<main>
  <section class="wrap hero">
    <h1>Наведите камеру — фото оживёт</h1>
    <p>Каждая карточка — это фотография и видео, которое появляется поверх неё в дополненной реальности. Ничего устанавливать не нужно: всё работает в браузере телефона.</p>
    <div class="hero-actions">
      <a class="btn btn-accent btn-lg" href="ar/">Запустить камеру</a>
      <a class="btn btn-lg" href="qr/">QR-коды для печати</a>
    </div>
    <div class="steps">
      <div class="step"><b>1</b><span>Сканируйте QR-код рядом с фотографией</span></div>
      <div class="step"><b>2</b><span>Наведите камеру на фотографию целиком</span></div>
      <div class="step"><b>3</b><span>Держите 1–2 секунды — появится видео</span></div>
    </div>
  </section>

  <section class="wrap section" id="cards">
    <div class="section-head">
      <div>
        <h2>Карточки</h2>
        <p>${items.length} шт. · режим <span class="mono">${escapeHtml(mode)}</span></p>
      </div>
    </div>
    <div class="grid">
      ${cards || '<div class="empty">Пока нет ни одной карточки. Добавьте её в ar.content.yml.</div>'}
    </div>
  </section>
</main>
${footer(depth)}
</body>
</html>
`;
}

function arPage(it, { stabilizationPreview = false, lockedPosePreview = false, surfacePosePreview = false, surfaceFillPreview = false } = {}) {
  if (surfaceFillPreview && !surfacePosePreview) throw new Error('Заполнение плаката требует пробной привязки к поверхности');
  const depth = 2;
  const p = P(depth);
  const cfg = {
    id: it.id,
    title: it.title,
    // При замене звуковой дорожки браузер должен получить новый MP4.
    video: `${p}${it.video}?v=${hashFile(path.join(ROOT, it.video))}`,
    poster: it.poster ? `${p}${it.poster}` : '',
    loop: it.loop,
    muted: it.muted,
    audio: it.audio,
    // Обновлённая метка должна загружаться сразу, даже если браузер сохранил старую.
    target: `${p}content/targets/${it.id}.mind?v=${hashFile(path.join(ROOT, 'content/targets', `${it.id}.mind`))}`,
    aspect: it.photoAspect || 4 / 3,
    videoAspect: it.videoAspect || 0,
    scale: it.scale,
    presentation: it.presentation || 'flat',
    // В образце видео целиком помещается в размеры плаката, без выхода за его края.
    fit: surfacePosePreview ? 'contain' : it.fit || 'cover',
    offsetY: it.offsetY,
    filterMinCF: it.filterMinCF,
    // Быстрее обновляем ориентацию в фильтре MindAR; мелкую дрожь затем
    // сглаживает отдельный фильтр позы. Только для пробной страницы.
    filterBeta: surfacePosePreview ? 200 : it.filterBeta,
    warmupTolerance: it.warmupTolerance,
    missTolerance: it.missTolerance,
    smoothing: it.smoothing,
    ...(stabilizationPreview ? { stabilizationPreview: true } : {}),
    ...(lockedPosePreview || surfacePosePreview ? { lockedPosePreview: true } : {}),
    ...(surfacePosePreview ? { surfacePosePreview: true } : {}),
    ...(surfaceFillPreview ? { surfaceFillPreview: true } : {}),
    music: it.music ? `${p}${it.music}` : '',
    musicVolume: it.musicVolume ?? null,
    musicFade: it.musicFade ?? null,
    hasTarget: it.hasTarget !== false,
  };
  return `${head({
    depth,
    title: `${it.title} — AR`,
    description: it.caption || 'AR-контент',
    extra: `<script type="application/json" id="ar-config">${JSON.stringify(cfg).replace(/</g, '\\u003c')}</script>
  <link rel="modulepreload" href="${p}assets/ar-viewer.js?v=${ASSET_VERSION}">
  <link rel="modulepreload" href="${p}vendor/mind-ar/dist/mindar-image-three.js">
  <link rel="modulepreload" href="${p}vendor/three/build/three.module.js">`,
  })}
<body class="ar-page${stabilizationPreview ? ' ar-preview' : ''}">
  <div id="ar-container"></div>

  <div class="ar-topbar">
    <a class="icon-btn" href="${p}" aria-label="Назад">←</a>
    <span class="ar-badge" id="ar-status"><span class="dot"></span><span id="ar-status-text">Ищу фото в кадре</span></span>
    <a class="icon-btn" id="ar-help-btn" href="#" aria-label="Как навести камеру">?</a>
  </div>

  <div class="ar-hud">
    <div class="ar-hud-text">
      <h1>${escapeHtml(it.title)}</h1>
      <p id="ar-hint" hidden>Держите фото в кадре · тап — пауза</p>
    </div>
    <div class="ar-hud-actions">
      <button class="btn btn-accent btn-pin" id="ar-pin" type="button" hidden>📌 Закрепить</button>
      ${stabilizationPreview ? '<button class="btn btn-accent" id="ar-unmute" type="button" hidden>▶ Начать видео со звуком</button>' : '<button class="icon-btn" id="ar-unmute" type="button" aria-label="Включить звук" hidden>🔇</button>'}
    </div>
  </div>

  <div id="ar-help" class="ar-message">
    <div class="ar-message-card">
      <h2>Как навести камеру</h2>
      <p>Держите телефон вертикально и наведите на это фото целиком — оно должно занимать половину кадра.</p>
      <img class="ar-ref" src="${p}${it.photo}?v=${hashFile(path.join(ROOT, it.photo))}" alt="Фото-метка">
      <p class="ar-tip">Свет должен падать на фото спереди, без бликов. Держите телефон неподвижно 1–2 секунды.</p>
      <button class="btn btn-accent btn-block" id="ar-help-close" type="button">Понятно</button>
    </div>
  </div>

  <div id="ar-pinned" class="ar-pinned" hidden>
    <video id="ar-pinned-video" playsinline webkit-playsinline preload="auto"></video>
    <div class="ar-pinned-bar">
      <button class="icon-btn" id="ar-pinned-close" type="button" aria-label="Вернуться к камере">✕</button>
      <button class="btn btn-accent" id="ar-pinned-back" type="button">← К камере</button>
      <button class="icon-btn" id="ar-pinned-sound" type="button" aria-label="Включить звук">🔊</button>
    </div>
  </div>

  <div id="ar-message" class="ar-message" role="alert"></div>
  ${stabilizationPreview ? '' : '<div id="ar-loading" class="ar-message show"><div class="ar-message-card"><h2>Запускаем камеру</h2><p>Разрешите доступ к камере — это требуется для AR.</p></div></div>'}

  <script>
window.AR_AUTO_REDIRECT = ${mode === 'ar' ? 'false' : 'true'};
// Страховка: если скрипт AR не загрузился или упал до старта камеры,
// экран «Запускаем камеру» не должен висеть вечно.
setTimeout(function () {
  if (window.__ar) return;
  var box = document.getElementById('ar-message');
  if (!box || box.classList.contains('show')) return;
  var id = ${JSON.stringify(it.id)};
  box.innerHTML = '<div class="ar-message-card"><h2>AR не загрузился</h2>' +
    '<p>Страница не смогла загрузить свои файлы — обычно это слабая связь. Проверьте интернет и перезагрузите страницу.</p>' +
    '<button class="btn btn-accent btn-block" type="button" onclick="location.reload()">Перезагрузить</button>' +
    '<a class="btn btn-ghost btn-block" href="../../c/' + encodeURIComponent(id) + '/">Открыть видео без камеры</a>' +
    '<a class="btn btn-ghost btn-block" href="../../">Все карточки</a></div>';
  box.classList.add('show');
  var loading = document.getElementById('ar-loading');
  if (loading) loading.classList.add('hidden');
}, 12000);
</script>
  <script type="module" src="${p}assets/ar-viewer.js?v=${ASSET_VERSION}"></script>
</body>
</html>
`;
}

function cardPage(it) {
  const depth = 2;
  const p = P(depth);
  return `${head({ depth, title: `${it.title} — видео`, description: it.caption || '' })}
<body>
${topbar(depth)}
<main class="wrap card-page">
  <div class="card-hero">
    ${
      it.video
        ? `<video src="${p}${it.video}?v=${hashFile(path.join(ROOT, it.video))}" ${it.poster ? `poster="${p}${it.poster}"` : ''} controls playsinline preload="metadata" ${it.loop ? 'loop' : ''} data-has-voice="${it.hasVoice ? '1' : '0'}"></video>`
        : `<img class="hero-photo" src="${p}${it.photo}" alt="${escapeHtml(it.title)}">`
    }
    <div class="card-hero-body">
      <h1>${escapeHtml(it.title)}</h1>
      <p>${escapeHtml(it.caption)}</p>
      ${
        it.video && it.hasVoice === false
          ? `<p class="warn-silent">⚠️ Это видео пока без озвучки — играет только музыка. Скажите, если нужно записать голос.</p>`
          : ''
      }
      <div class="row">
        <a class="btn btn-accent" href="${p}ar/${it.id}/">Смотреть в AR</a>
        ${it.url ? `<a class="btn" href="${escapeHtml(it.url)}" rel="noopener" target="_blank">Оригинал</a>` : ''}
        <a class="btn btn-ghost" href="${p}">Все карточки</a>
      </div>
    </div>
  </div>
</main>
${footer(depth)}
</body>
</html>
`;
}

function qrPage() {
  const depth = 1;
  const p = P(depth);
  return `${head({ depth, title: `QR-коды — ${siteTitle}` })}
<body>
${topbar(depth, 'qr')}
<main class="wrap section">
  <div class="section-head no-print">
    <div>
      <h2>QR-коды</h2>
      <p>Ведёт на <span class="mono">${escapeHtml(baseUrl)}/ar/&lt;id&gt;/</span></p>
    </div>
    <button class="btn" onclick="window.print()">Печать</button>
  </div>
  <p class="no-print"><a class="btn btn-accent" href="qr-codes-png.zip" download>Скачать все QR-коды в PNG</a></p>
  <div class="notice no-print" style="margin-bottom:20px">
    <span>🖨️</span>
    <span><strong>Совет:</strong> печатайте QR не меньше 30×30 мм, с белым полем вокруг. Файлы также лежат в <span class="mono">public/qr/</span> — векторные SVG, годятся и для типографии, и для быстрой печати.</span>
  </div>
  <div class="qr-grid" id="qr-grid"></div>
</main>
${footer(depth)}
<script>window.AR_ROOT = ${JSON.stringify(p.replace(/\/+$/, ''))};</script>
<script src="${p}data.js"></script>
<script src="${p}assets/app.js"></script>
<script>window.AR_QR && AR_QR.renderGallery();</script>
</body>
</html>
`;
}

function makePage() {
  const depth = 1;
  const p = P(depth);
  return `${head({
    depth,
    title: `Добавить фото — ${siteTitle}`,
    extra: `<link rel="modulepreload" href="${p}assets/compile.js?v=${ASSET_VERSION}">`,
  })}
<body>
${topbar(depth, 'make')}
<main class="wrap section">
  <div class="section-head">
    <div>
      <h2>AR-метка из фото</h2>
      <p>Сделайте AR-метку прямо в браузере — файл <span class="mono">&lt;id&gt;.mind</span> положите в <span class="mono">content/targets/</span>.</p>
    </div>
  </div>

  <div class="notice" style="margin-bottom:18px">
    <span>ℹ️</span>
    <span>Скрипт работает локально в вашем браузере, фото никуда не отправляются. Компиляция тяжёлая: на телефоне может занять до минуты.</span>
  </div>

  <label class="dropzone" id="dropzone" for="photo-input">
    <input type="file" id="photo-input" accept="image/*" hidden>
    <div class="dz-title"><strong>Выберите фото</strong></div>
    <div class="dz-sub">или перетащите файл сюда · JPEG/PNG · лучше 800–1600 px</div>
  </label>

  <div class="field" style="margin-top:16px">
    <label for="item-id">id карточки (латиница, цифры, дефис)</label>
    <input class="input mono" id="item-id" placeholder="например: door-center">
  </div>

  <button class="btn btn-accent btn-lg" id="compile-btn" disabled>Собрать AR-метку</button>
  <div class="progress"><i id="compile-progress"></i></div>
  <div class="compile-list" id="compile-result"></div>
</main>
${footer(depth)}
<script type="module" src="${p}assets/compile.js?v=${ASSET_VERSION}"></script>
</body>
</html>
`;
}

function arIndexPage() {
  const depth = 1;
  const p = P(depth);
  return `${head({ depth, title: `AR — ${siteTitle}` })}
<body>
${topbar(depth)}
<main class="wrap section">
  <div class="section-head"><div><h2>Что открыть в AR?</h2><p>Выберите карточку — откроется камера.</p></div></div>
  <div class="grid">
    ${
      items
        .map(
          (it) => `<article class="card">
      <a class="card-thumb" href="${it.id}/" style="background-image:url('${escapeHtml(it.poster || it.photo)}')"><span class="tag">AR</span></a>
      <div class="card-body"><h3>${escapeHtml(it.title)}</h3><div class="card-actions"><a class="btn btn-accent" href="${it.id}/">Открыть AR</a></div></div>
    </article>`,
        )
        .join('\n') || '<div class="empty">Нет карточек. Добавьте их в ar.content.yml.</div>'
    }
  </div>
</main>
${footer(depth)}
</body>
</html>
`;
}

function notFoundPage() {
  return `${head({ depth: 0, title: `Не найдено — ${siteTitle}` })}
<body>
${topbar(0)}
<main class="wrap section">
  <h2>Страница не найдена</h2>
  <p style="color:var(--muted)">Возможно, карточку переименовали или удалили.</p>
  <a class="btn btn-accent" href="./">На главную</a>
</main>
</body>
</html>
`;
}

function favicon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="16" fill="${escapeHtml(accent)}"/>
  <text x="32" y="44" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="30" font-weight="700" fill="#140608">${escapeHtml(brand)}</text>
</svg>
`;
}

const STATIC_FILES = [
  'assets/ar.css',
  'assets/ar-viewer.js',
  'assets/ar-pose-stabilizer.js',
  'assets/ar-pose-stabilizer-locked.js',
  'assets/ar-pose-stabilizer-surface.js',
  'assets/app.js',
  'assets/compile.js',
  'vendor/qrcode/qrcode.js',
  'vendor/three/build/three.module.js',
  'vendor/three/examples/jsm/renderers/CSS3DRenderer.js',
  'vendor/mind-ar/dist/mindar-image-three.js',
  'vendor/mind-ar/dist/controller-mGt1s8dJ.js',
  'vendor/mind-ar/dist/ui-fBadYuor.js',
  'vendor/mindar/compiler.js',
];

function copyStatic() {
  for (const rel of STATIC_FILES) {
    const src = path.join(ROOT, rel);
    if (!exists(src)) continue;
    if (rel === 'assets/ar-viewer.js' || rel === 'assets/ar-pose-stabilizer-surface.js') {
      let code = fs.readFileSync(src, 'utf8');
      for (const name of ['ar-pose-stabilizer.js', 'ar-pose-stabilizer-locked.js', 'ar-pose-stabilizer-surface.js']) {
        code = code.replace(`'./${name}'`, `'./${name}?v=${moduleVersion(name)}'`);
      }
      fs.writeFileSync(path.join(publicDir, rel), code);
    } else copyFile(src, path.join(publicDir, rel));
  }
}

function prepareItems() {
  for (const it of items) {
    const photoPath = it.photo ? path.join(ROOT, it.photo) : '';
    const videoPath = it.video ? path.join(ROOT, it.video) : '';
    if (photoPath && exists(photoPath)) {
      const size = imageSize(photoPath);
      if (size) it.photoAspect = +(size.width / size.height).toFixed(4);
      it.photoW = size?.width;
      it.photoH = size?.height;
      it.photoSize = fs.statSync(photoPath).size;
    }
    if (videoPath && exists(videoPath)) {
      const size = videoSize(videoPath);
      if (size) it.videoAspect = +(size.width / size.height).toFixed(4);
      it.videoW = size?.width;
      it.videoH = size?.height;
      it.videoSize = fs.statSync(videoPath).size;
      // есть ли в ролике настоящий звук (у части видео дорожка пустая — тишина)
      it.hasVoice = hasAudibleTrack(videoPath);
    }
    // как видео ложится на фото: карточка важнее общих настроек в ar.config.yml.
    // по умолчанию — плашмя, «ожившая картина»; 'screen' — только если явно попросили.
    const arCfg = site.ar || {};
    const presentation = it.presentation || arCfg.presentation;
    const fit = it.fit || arCfg.fit;
    // стабильность: карточка → общие настройки → значения по умолчанию в вьюере
    for (const key of ['filterMinCF', 'filterBeta', 'warmupTolerance', 'missTolerance', 'smoothing']) {
      if (it[key] === undefined) it[key] = arCfg[key];
    }
    // музыка: карточка → общие настройки
    const musicCfg = site.music || {};
    if (!it.music && musicCfg.file) it.music = musicCfg.file;
    if (it.musicVolume === null || it.musicVolume === undefined) it.musicVolume = musicCfg.volume;
    it.musicFade = musicCfg.fade;
    it.presentation = presentation === 'screen' ? 'screen' : 'flat';
    it.fit = fit === 'contain' ? 'contain' : 'cover';
    it.hasTarget = exists(path.join(ROOT, 'content/targets', `${it.id}.mind`));
  }
}

function copyMedia() {
  for (const it of items) {
    for (const key of ['photo', 'video', 'poster', 'music']) {
      const rel = it[key];
      if (!rel) continue;
      const src = path.join(ROOT, rel);
      if (exists(src)) copyFile(src, path.join(publicDir, rel));
    }
  }
  // папка с вариантами музыки — целиком, чтобы работала страница прослушивания
  const musicDir = path.join(ROOT, 'media/music');
  if (exists(musicDir)) {
    ensureDir(path.join(publicDir, 'media/music'));
    for (const f of fs.readdirSync(musicDir)) {
      if (f.endsWith('.mp3')) copyFile(path.join(musicDir, f), path.join(publicDir, 'media/music', f));
    }
  }
}

function musicPage() {
  const depth = 1;
  const p = P(depth);
  const dir = path.join(ROOT, 'media/music');
  const titles = {
    telegraph: 'Тихий телеграф',
    ether: 'Эфир',
    waltz: 'Старый вальс',
  };
  const tracks = exists(dir)
    ? fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.mp3'))
        .sort()
        .map((f) => {
          const id = f.replace(/\.mp3$/, '');
          const size = humanSize(fs.statSync(path.join(dir, f)).size);
          return `<div class="music-card">
      <h3>${escapeHtml(titles[id] || id)}</h3>
      <p class="muted small">${escapeHtml(f)} · ${size}</p>
      <audio controls preload="none" src="${p}media/music/${encodeURIComponent(f)}"></audio>
    </div>`;
        })
        .join('\n')
    : '<p class="muted">Файлов пока нет. Запустите <span class="mono">node tools/make-music.mjs</span>.</p>';

  return `${head({ depth, title: 'Музыка — прослушивание' })}
<body>
${topbar(depth)}
<main class="wrap">
  <h1>Выбор фоновой музыки</h1>
  <p class="muted">Три варианта, все синтезированы под длину ваших видео. Слушайте и выберите — потом подключу выбранный ко всем карточкам.</p>
  <div class="music-list">
${tracks}
  </div>
</main>
${footer(depth)}
</body>
</html>
`;
}

function writePages() {
  const pages = {
    'index.html': indexPage(),
    'ar/index.html': arIndexPage(),
    'qr/index.html': qrPage(),
    'make/index.html': makePage(),
    'music/index.html': musicPage(),
    '404.html': notFoundPage(),
    'assets/favicon.svg': favicon(),
  };
  for (const it of items) {
    // Одобренный режим стабилизации и запуска со звуком теперь используется
    // основными AR-страницами; существующие QR ведут на эти же адреса.
    pages[`ar/${it.id}/index.html`] = arPage(it, { stabilizationPreview: true });
    if (process.env.PREVIEW === '1') {
      pages[`ar-test/${it.id}/index.html`] = arPage(it, { stabilizationPreview: true });
      pages[`ar-locked-test/${it.id}/index.html`] = arPage(it, { stabilizationPreview: true, lockedPosePreview: true });
      pages[`ar-surface-test/${it.id}/index.html`] = arPage(it, { stabilizationPreview: true, surfacePosePreview: true });
      pages[`ar-full-poster-test/${it.id}/index.html`] = arPage(it, { stabilizationPreview: true, surfacePosePreview: true, surfaceFillPreview: true });
    }
    pages[`c/${it.id}/index.html`] = cardPage(it);
  }
  if (process.env.PREVIEW === '1') {
    const links = items.map((it) => `<li><a href="${encodeURIComponent(it.id)}/">${escapeHtml(it.title)}</a></li>`).join('\n');
    pages['ar-test/index.html'] = `${head({ depth: 1, title: 'Проверка стабильности AR' })}
<body>${topbar(1)}<main class="wrap"><h1>Проверка стабильности AR</h1>
<p>Выберите плакат, разрешите камеру и наведите на него телефон. Здесь используются те же настройки AR, что и на основных страницах.</p>
<ul>${links}</ul><p>Основные AR-карточки также доступны с главной страницы и по QR-кодам.</p></main>${footer(1)}</body></html>`;
    pages['ar-locked-test/index.html'] = `${head({ depth: 1, title: 'Проверка привязки к плакату' })}
<body>${topbar(1)}<main class="wrap section"><h1>Проверка привязки к плакату</h1>
<p>Выберите плакат, разрешите доступ к камере и наведите на него телефон. Медленно переместите и поверните телефон, не убирая плакат из кадра.</p>
<ul>${links}</ul><p>Это пробная версия. Основные QR-коды пока не менялись.</p></main>${footer(1)}</body></html>`;
    pages['ar-surface-test/index.html'] = `${head({ depth: 1, title: 'Проверка видео на плоскости плаката' })}
<body>${topbar(1)}<main class="wrap section"><h1>Видео на плоскости плаката — проба</h1>
<p>Выберите нужный плакат, разрешите камеру и наведите на него телефон. Медленно подвигайте телефоном, не убирая плакат из кадра.</p>
<ul>${links}</ul><p>Это новая проба. Основные QR-коды пока не изменены.</p></main>${footer(1)}</body></html>`;
    pages['ar-full-poster-test/index.html'] = `${head({ depth: 1, title: 'Проба видео по размеру плаката' })}
<body>${topbar(1)}<main class="wrap section"><h1>Видео по размеру плаката</h1>
<p>Выберите плакат и наведите на него камеру. В этой пробе видео заполняет плакат без обрезки кадра.</p>
<ul>${links}</ul><p>Это пробная версия; основные QR-коды пока не менялись.</p></main>${footer(1)}</body></html>`;
  }
  for (const [rel, html] of Object.entries(pages)) {
    const file = path.join(publicDir, rel);
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, html);
  }
}

// ── страница-образец ───────────────────────────────────────────────────────
// Временная страница для согласования правок: показывает ролик из
// media/video/<id>-retimed.mp4, не меняя саму карточку. Ссылки внутри
// страницы — ОТНОСИТЕЛЬНЫЕ (video лежит рядом с index.html): если приписать
// папку, плеер запросит /preview/preview/<файл> и ничего не проиграет.
function writePreview() {
  const dir = path.join(publicDir, 'preview');
  ensureDir(dir);
  const items2 = [];
  for (const it of items) {
    const src = path.join(ROOT, 'media/video', `${it.id}-retimed.mp4`);
    if (!exists(src)) continue;
    copyFile(src, path.join(dir, `${it.id}.mp4`));
    const previewTitle = it.title;
    items2.push({ id: it.id, title: previewTitle, size: fs.statSync(src).size });
  }
  if (!items2.length) return;
  const blocks = items2
    .map(
      (x) => `
    <section>
      <h2>${escapeHtml(x.title)}</h2>
      <p class="meta">образец · ${humanSize(x.size)}</p>
      <video src="${x.id}.mp4" controls playsinline preload="metadata"></video>
    </section>`,
    )
    .join('\n');
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#0d0f12">
  <title>Образец правки · ${escapeHtml(siteTitle)}</title>
  <style>
    body{margin:0;padding:18px;background:#0d0f12;color:#e8eaed;
         font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
    h1{font-size:19px;margin:0 0 6px}
    .lead{color:#9aa0a6;font-size:14px;margin:0 0 20px}
    section{margin:0 0 28px}
    h2{font-size:16px;margin:0 0 2px;color:#fff}
    .meta{color:#9aa0a6;font-size:13px;margin:0 0 10px}
    video{width:100%;max-width:420px;border-radius:12px;display:block;background:#000}
    a{color:#ff8a5c}
  </style>
</head>
<body>
  <h1>Образец правки</h1>
  <p class="lead">Это предпросмотр для согласования. Сами карточки на сайте пока не менялись.</p>
${blocks}
  <p class="lead" style="margin-top:24px"><a href="../">← вернуться в галерею</a></p>
</body>
</html>
`,
  );
}

// Отдельный образец со встроенной музыкой: без фонового плеера сайта,
// чтобы пользователь услышал именно звук, записанный в MP4.
function writeMusicPreview() {
  const sample = path.join(ROOT, 'media/video/bonch-music-preview.mp4');
  if (!exists(sample)) return;
  const dir = path.join(publicDir, 'preview/music');
  ensureDir(dir);
  copyFile(sample, path.join(dir, 'bonch.mp4'));
  const html = `${head({ depth: 2, title: 'Образец — музыка в видео' })}
<body>${topbar(2)}<main class="wrap section"><h1>Музыка внутри видео</h1>
<p>Образец: Михаил Александрович Бонч-Бруевич. Музыка записана в сам ролик и отдельно на этой странице не воспроизводится.</p>
<video src="bonch.mp4?v=${hashFile(sample)}" controls playsinline preload="metadata" style="width:100%;max-width:420px"></video>
<p>Это образец для согласования — основные карточки пока не менялись.</p>
<p><a href="../../">← На главную</a></p></main>${footer(2)}</body></html>`;
  fs.writeFileSync(path.join(dir, 'index.html'), html);
}

// Один архив со всеми актуальными MP4: видео уже сжаты, поэтому добавляем
// их без повторного сжатия и читаем потоками, не сохраняя архив в Git.
async function writeVideoDownload() {
  const dir = path.join(publicDir, 'download');
  ensureDir(dir);
  const archive = path.join(dir, 'videos.zip');
  const output = fs.createWriteStream(archive);
  const done = finished(output);
  done.catch(() => {}); // ошибка будет передана наружу после закрытия потока
  const zip = new Zip((err, data, final) => {
    if (err) { output.destroy(err); return; }
    output.write(data);
    if (final) output.end();
  });
  try {
    for (const [index, it] of items.entries()) {
      const file = path.join(publicDir, it.video || '');
      if (!it.video || !exists(file)) throw new Error(`Нет видео для архива: ${it.id}`);
      const entry = new ZipPassThrough(`${String(index + 1).padStart(2, '0')}-${it.id}.mp4`);
      entry.mtime = new Date('2020-01-01T00:00:00Z');
      zip.add(entry);
      for await (const chunk of fs.createReadStream(file)) {
        entry.push(chunk, false);
        if (output.writableNeedDrain) await once(output, 'drain');
      }
      entry.push(new Uint8Array(0), true);
    }
    zip.end();
    await done;
  } catch (err) {
    output.destroy();
    await done.catch(() => {});
    throw err;
  }

  const links = items.map((it) => `<li><a href="../${escapeHtml(it.video)}?v=${hashFile(path.join(ROOT, it.video))}" download>${escapeHtml(it.title)}</a></li>`).join('\n');
  const html = `${head({ depth: 1, title: 'Скачать видео' })}
<body>${topbar(1)}<main class="wrap section"><h1>Скачать видео</h1>
<p>Все видео с музыкой в одном архиве (${humanSize(fs.statSync(archive).size)}).</p>
<p><a class="btn btn-accent" href="videos.zip?v=${hashFile(archive)}" download>Скачать все видео</a></p>
<h2>Или скачайте по одному</h2><ul>${links}</ul></main>${footer(1)}</body></html>`;
  fs.writeFileSync(path.join(dir, 'index.html'), html);
}

function writeQr() {
  const dir = path.join(publicDir, 'qr');
  const pngFiles = {};
  for (const [index, it] of items.entries()) {
    const url = itemUrl(baseUrl, it.id);
    fs.writeFileSync(path.join(dir, `${it.id}.svg`), qrSvg(url, { size: 1024 }));
    const png = qrPng(url);
    fs.writeFileSync(path.join(dir, `${it.id}.png`), png);
    pngFiles[`${String(index + 1).padStart(2, '0')}-${it.id}.png`] = png;
  }
  fs.writeFileSync(path.join(dir, 'qr-codes-png.zip'), zipSync(pngFiles, { level: 0, mtime: new Date('2020-01-01T00:00:00Z') }));
}

async function writeTargets() {
  ensureDir(path.join(ROOT, 'content/targets'));
  ensureDir(path.join(publicDir, 'content/targets'));
  const results = [];
  for (const it of items) {
    const photo = path.join(ROOT, it.photo);
    if (!it.photo || !exists(photo)) {
      results.push({ id: it.id, ok: false, reason: `нет файла ${it.photo}` });
      continue;
    }
    const out = path.join(ROOT, 'content/targets', `${it.id}.mind`);
    try {
      let info;
      if (exists(out) && !process.env.FORCE) {
        info = { bytes: fs.statSync(out).size, cached: true };
      } else {
        info = await buildTarget(photo, out, { id: it.id });
      }
      copyFile(out, path.join(publicDir, 'content/targets', `${it.id}.mind`));
      results.push({ id: it.id, ok: true, ...info });
    } catch (err) {
      results.push({ id: it.id, ok: false, reason: err.message });
    }
  }
  return results;
}

function printSummary(targetResults = []) {
  console.log(`\n📦 ${siteTitle} → ${baseUrl}`);
  console.log(`   режим: ${mode} · карточек: ${items.length}\n`);
  for (const it of items) {
    const states = [];
    states.push(it.photoW ? `фото ${it.photoW}×${it.photoH}` : 'фото ✖');
    if (it.video) states.push(it.videoW ? `видео ${it.videoW}×${it.videoH} ${humanSize(it.videoSize)}` : 'видео ✖');
    const t = targetResults.find((r) => r.id === it.id);
    if (t) states.push(t.ok ? `метка ${humanSize(t.bytes)}${t.cached ? ' (из кэша)' : ''}` : `метка ✖ (${t.reason})`);
    else if (it.hasTarget) states.push('метка (уже была)');
    console.log(`   • ${it.id.padEnd(16)} ${states.join(' · ')}`);
  }
  const bad = targetResults.filter((r) => !r.ok);
  if (bad.length) {
    console.log('\n⚠ Не удалось собрать метки:');
    for (const b of bad) console.log(`   - ${b.id}: ${b.reason}`);
    console.log('   Фото должно быть JPEG/PNG с большим количеством деталей.');
  }
  console.log('\n✅ Готово: public/');
  console.log('   Локально: npm run serve   ·   Публикация: пуш в main (GitHub Actions)\n');
}

async function main() {
  prepareItems();

  if (onlyTargets) {
    const results = await writeTargets();
    printSummary(results);
    return;
  }

  ensureDir(publicDir);

  let targetResults = [];
  if (!noTargets) {
    console.log('\n⏳ Компилирую AR-метки (первый запуск может занять минуту)…');
    targetResults = await writeTargets();
    for (const it of items) it.hasTarget = exists(path.join(publicDir, 'content/targets', `${it.id}.mind`));
  }

  copyStatic();
  copyMedia();
  writeJsonData();
  writePages();
  writeQr();
  await writeVideoDownload();
  // страница-образец нужна только на время согласования правок
  if (process.env.PREVIEW === '1') {
    writePreview();
    writeMusicPreview();
  }

  printSummary(targetResults);
}

main().catch((err) => {
  console.error('\n✖ Сборка упала:', err);
  process.exit(1);
});
