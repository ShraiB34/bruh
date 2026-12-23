#!/usr/bin/env node
// Дымовой тест AR-кода без камеры и без браузера.
//  node tools/verify-ar.mjs
//
// Собирает assets/ar-viewer.js в один бандл (esbuild) и запускает его в мок-окружении
// браузера (настоящий WebGL в Node не поднять, поэтому mind-ar подменён заглушкой).
// Проверяем то, что реально ломалось и то, что нельзя проверять руками с телефона:
//   1) весь код (three.js + mind-ar) собирается и пути импортов верны;
//   2) при отказе камеры экран «Запускаем камеру» скрывается, текст понятный;
//   3) «Закрепить» останавливает камеру и показывает видео на весь экран,
//      а «К камере» возвращает AR и продолжает с того же места.
import path from 'node:path';
import { ROOT } from './lib.mjs';
import * as esbuild from 'esbuild';
import * as THREE from '../vendor/three/build/three.module.js';

const entry = path.join(ROOT, 'assets/ar-viewer.js');

// mind-ar тянет node-модули (fs/util/buffer) в ветках, которые в браузере не выполняются.
// Заглушаем их — иначе бандл не собрать.
const nodeStubs = {
  name: 'node-stubs',
  setup(build) {
    for (const mod of ['fs', 'util', 'buffer', 'path']) {
      build.onResolve({ filter: new RegExp(`^${mod}$`) }, () => ({ path: mod, namespace: 'node-stub' }));
    }
    build.onLoad({ filter: /.*/, namespace: 'node-stub' }, () => ({
      contents: [
        'const TE = globalThis.TextEncoder;',
        'const TD = globalThis.TextDecoder;',
        'export default { TextEncoder: TE, TextDecoder: TD };',
        'export { TE as TextEncoder, TD as TextDecoder };',
        'export const readFileSync = () => {};',
        'export const isBuffer = () => false;',
        'export const promisify = (fn) => fn;',
      ].join('\n'),
      loader: 'js',
    }));
  },
};

// Шаг 1: настоящий бандл — проверяем, что все пути импортов разрешаются.
try {
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2019',
    logLevel: 'silent',
    platform: 'browser',
    plugins: [nodeStubs],
  });
} catch (err) {
  console.error('\n✖ AR-код не собирается — значит в браузере он тоже не загрузится:');
  console.error(String(err.message || err).split('\n').slice(0, 12).join('\n'));
  process.exit(1);
}

const fakeMindar = {
  name: 'fake-mindar',
  setup(build) {
    build.onResolve({ filter: /mindar-image-three\.js$/ }, () => ({ path: 'fake-mindar', namespace: 'fake' }));
    build.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({
      contents: `
        const noop = () => {};
        export class MindARThree {
          constructor(args) {
            this.initArgs = args;
            this.stopped = 0;
            this.started = 0;
            this.anchors = [];
            this.renderer = { render: noop, setAnimationLoop(fn) { this.loop = fn; }, domElement: { style: {} } };
            this.scene = new globalThis.__AR_TEST_THREE.Group();
            this.camera = {};
          }
          addAnchor() {
            const anchor = { group: new globalThis.__AR_TEST_THREE.Group(), onTargetFound: null, onTargetLost: null, onTargetUpdate: null, visible: true };
            this.scene.add(anchor.group);
            this.anchors.push(anchor);
            return anchor;
          }
          async start() {
            this.started += 1;
            // камера «отказывает» только при первом запуске — так проверяем возврат из закрепления
            if (globalThis.__AR_TEST_MODE === 'deny-first' && this.started === 1) {
              const err = new Error('Permission denied');
              err.name = 'NotAllowedError';
              throw err;
            }
          }
          stop() {
            this.stopped += 1;
          }
        }
      `,
      loader: 'js',
    }));
  },
};

const bundle = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2019',
  logLevel: 'silent',
  platform: 'browser',
  plugins: [nodeStubs, fakeMindar],
});

const code = bundle.outputFiles[0].text;

/* ─────────── мок-окружение браузера ─────────── */

function makeEl() {
  const classes = new Set();
  const node = {
    children: [],
    handlers: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    get className() {
      return [...classes].join(' ');
    },
    innerHTML: '',
    textContent: '',
    style: {},
    hidden: false,
    width: 0,
    height: 0,
    clientWidth: 390,
    clientHeight: 844,
    currentTime: 0,
    muted: true,
    paused: true,
    videoWidth: 1080,
    videoHeight: 1920,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      this.handlers[type] = fn;
    },
    removeEventListener() {},
    dispatch(type) {
      globalThis.__AR_TEST_GESTURE = true;
      try { return this.handlers[type]?.({ preventDefault() {}, target: { closest: () => null } }); }
      finally { globalThis.__AR_TEST_GESTURE = false; }
    },
    setAttribute() {},
    getAttribute() {
      return null;
    },
    removeAttribute() {},
    load() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getContext: () => null,
    play() {
      this.playCalls = (this.playCalls || 0) + 1;
      if (this.tagName === 'VIDEO' && !this.muted && globalThis.__AR_BLOCK_SOUND && !globalThis.__AR_SOUND_UNLOCKED) {
        if (globalThis.__AR_TEST_GESTURE) globalThis.__AR_SOUND_UNLOCKED = true;
        else return Promise.reject(Object.assign(new Error('Autoplay blocked'), { name: 'NotAllowedError' }));
      }
      if (this.tagName === 'VIDEO' && globalThis.__AR_HOLD_PLAY) {
        return new Promise((resolve) => { globalThis.__AR_RESOLVE_PLAY = () => { this.paused = false; resolve(); }; });
      }
      this.paused = false;
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
    },
  };
  return node;
}

/** Поднимает «страницу» и возвращает узлы + запускает код вьюера. */
function mountPage({ cameraDenied, stabilizationPreview = false, lockedPosePreview = false, surfacePosePreview = false, surfaceFillPreview = false, blockSound = false, musicEnabled = true }) {
  const nodes = {
    '#ar-config': Object.assign(makeEl(), {
      textContent: JSON.stringify({
        id: 'bell',
        title: 'Тест',
        video: '../../media/video/bell.mp4',
        target: '../../content/targets/bell.mind',
        hasTarget: true,
        aspect: 0.6667,
        filterBeta: surfacePosePreview ? 200 : 6,
        smoothing: 0.22,
        fit: surfacePosePreview ? 'contain' : 'cover',
        stabilizationPreview,
        lockedPosePreview: lockedPosePreview || surfacePosePreview,
        surfacePosePreview,
        surfaceFillPreview,
        audio: stabilizationPreview,
        muted: !stabilizationPreview,
        music: musicEnabled ? '../../media/music/telegraph-am.mp3' : '',
        musicVolume: 0.07,
        musicFade: 0.01,
      }),
    }),
    '#ar-container': Object.assign(makeEl(), { parentElement: { insertBefore() {}, appendChild() {} } }),
    '#ar-message': makeEl(),
    '#ar-loading': makeEl(),
    '#ar-pinned': makeEl(),
    '#ar-pinned-video': makeEl(),
    '#ar-pinned-close': makeEl(),
    '#ar-pinned-back': makeEl(),
    '#ar-pinned-sound': makeEl(),
    '#ar-pin': Object.assign(makeEl(), { hidden: true }),
    '#ar-unmute': Object.assign(makeEl(), { hidden: true }),
    '#ar-status': makeEl(),
    '#ar-status-text': makeEl(),
    '#ar-hint': makeEl(),
    '#ar-help': makeEl(),
  };
  nodes['#ar-pinned'].hidden = true;

  const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
  const bodyClasses = new Set();

  globalThis.__AR_TEST_THREE = THREE;
  globalThis.__AR_BLOCK_SOUND = blockSound;
  globalThis.__AR_SOUND_UNLOCKED = false;
  globalThis.__AR_TEST_GESTURE = false;
  globalThis.__AR_TEST_VIDEO = null;
  globalThis.__AR_HOLD_PLAY = false;
  globalThis.__AR_RESOLVE_PLAY = null;
  globalThis.__AR_TEST_MODE = cameraDenied ? 'deny-first' : 'ok';
  globalThis.__AR_NODES = nodes;

  globalThis.window = {
    AR_AUTO_REDIRECT: true,
    addEventListener() {},
  };

  globalThis.document = {
    documentElement: { style: {} },
    createElementNS: (ns, tag) => Object.assign(makeEl(), { tagName: String(tag).toUpperCase() }),
    querySelector: (sel) => nodes[sel] || null,
    getElementById: (id) => nodes[`#${id}`] || null,
    createElement: (tag) => {
      const n = makeEl();
      n.tagName = tag.toUpperCase();
      if (tag === 'canvas') n.getContext = (type) => (type === 'webgl2' ? { getExtension: () => null } : null);
      if (tag === 'template') {
        const inner = makeEl();
        Object.defineProperty(n, 'content', { value: { firstChild: inner } });
        Object.defineProperty(n, 'innerHTML', { set() {}, get: () => '' });
      }
      return n;
    },
    getElementsByTagName: () => [globalThis.document.body],
    querySelectorAll: () => [],
    addEventListener() {},
    body: {
      appendChild(node) {
        if (node.tagName === 'VIDEO') globalThis.__AR_TEST_VIDEO = node;
      },
      classList: {
        add: (c) => bodyClasses.add(c),
        remove: (c) => bodyClasses.delete(c),
        contains: (c) => bodyClasses.has(c),
      },
    },
    head: { appendChild() {} },
    hidden: false,
  };

  globalThis.location = { protocol: 'https:', hostname: 'example.test', replace() {} };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => (cameraDenied ? Promise.reject(denied) : Promise.resolve({})) } },
  });
  const audios = [];
  globalThis.Audio = class {
    constructor(src) {
      this.src = src;
      this.volume = 0;
      this.currentTime = 0;
      this.loop = false;
      this.played = 0;
      this.paused = true;
      audios.push(this);
    }
    play() {
      this.played += 1;
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  };
  globalThis.__AR_AUDIOS = audios;

  globalThis.HTMLCanvasElement = class {};
  globalThis.requestAnimationFrame = () => 0;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.self = globalThis.window;

  // eslint-disable-next-line no-new-func
  new Function(code)();

  return { nodes, bodyClasses };
}

let failed = false;
const fail = (msg) => {
  failed = true;
  console.error(`  ✖ ${msg}`);
};
const ok = (msg) => console.log(`  ✔ ${msg}`);

console.log('\n🧪 Дымовой тест AR-кода\n');
ok('все импорты (three.js, mind-ar, вьюер) разрешаются и собираются в бандл');

/* ─────────── сценарий 1: камера отказывает ─────────── */
{
  const { nodes } = mountPage({ cameraDenied: true });
  await new Promise((r) => setTimeout(r, 1200));

  const box = nodes['#ar-message'];
  const loading = nodes['#ar-loading'];

  if (!box.classList.contains('show')) fail('сообщение об ошибке камеры не показано — пользователь видит пустой экран');
  else ok('показано сообщение об ошибке');

  if (box.innerHTML.includes('Запускаем камеру')) fail('в сообщении остался экран загрузки');
  if (!/aA|замок|Разрешить/.test(box.innerHTML)) fail('в сообщении нет подсказки, как включить камеру');
  else ok('есть подсказка «как разрешить камеру»');

  if (!loading.classList.contains('hidden')) fail('экран «Запускаем камеру» не скрыт');
  else ok('экран загрузки скрыт');

  if (!/href="\.\.\/\.\.\/c\/bell\/"/.test(box.innerHTML)) fail('нет запасной ссылки на видео без камеры');
  else ok('есть запасная ссылка на видео без камеры');

  const ar = globalThis.window.__ar;
  if (!ar) fail('AR-объект не создан');
  else if (ar.initArgs?.filterBeta !== 6) fail(`filterBeta не передан в трекер (${ar.initArgs?.filterBeta})`);
  else ok('стабильность: filterBeta = 6 передана в трекер');
}

/* ─────────── сценарий 2: камера работает, закрепление ─────────── */
{
  const { nodes, bodyClasses } = mountPage({ cameraDenied: false });
  await new Promise((r) => setTimeout(r, 400));

  const ar = globalThis.window.__ar;
  const pinBtn = nodes['#ar-pin'];
  const pinned = nodes['#ar-pinned'];
  const pinnedVideo = nodes['#ar-pinned-video'];

  if (!ar) {
    fail('AR-объект не создан — сценарий закрепления не проверить');
  } else {
    // имитируем «фото найдено» — именно тогда появляется кнопка
    const anchor = ar.anchors?.[0];
    if (!anchor) fail('якорь не создан');
    else {
      anchor.onTargetFound?.();
      if (pinBtn.hidden) fail('после обнаружения фото кнопка «Закрепить» не появилась');
      else ok('кнопка «Закрепить» появляется, когда фото найдено');

      await pinBtn.dispatch('click');
      await new Promise((r) => setTimeout(r, 50));

      if (ar.stopped < 1) fail('камера не остановлена при закреплении');
      else ok('«Закрепить» останавливает камеру');

      if (pinned.hidden) fail('закреплённая панель не показана');
      else ok('закреплённое видео показано на весь экран');

      if (!bodyClasses.has('ar-is-pinned')) fail('интерфейс AR не спрятан в режиме закрепления');

      // возврат к камере
      await nodes['#ar-pinned-back'].dispatch('click');
      await new Promise((r) => setTimeout(r, 100));

      if (pinned.hidden !== true) fail('панель закрепления не закрылась');
      else if (ar.started < 2) fail('камера не запущена заново после возврата');
      else ok('«К камере» возвращает AR и продолжает с того же места');

      if (pinnedVideo.src !== '' && !pinnedVideo.src) fail('источник закреплённого видео не очищен');

      // музыка
      const audio = globalThis.__AR_AUDIOS?.[0];
      if (!audio) fail('фоновый трек не создан');
      else if (!String(audio.src).endsWith('telegraph-am.mp3')) fail(`неверный файл музыки: ${audio.src}`);
      else if (audio.played < 1) fail('музыка не запустилась при появлении ролика');
      else if (!(audio.volume > 0)) fail('громкость музыки осталась нулевой');
      else if (audio.volume > 0.2) fail(`музыка слишком громкая для фона: ${audio.volume}`);
      else ok(`музыка: ${audio.src.split('/').pop()}, тихо (${audio.volume.toFixed(2)}) и зациклена (${audio.loop})`);
    }
  }
}

/* ─────────── сценарий 3: пробная стабилизация в живом цикле ─────────── */
{
  const { nodes } = mountPage({ cameraDenied: false, stabilizationPreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const ar = globalThis.window.__ar;
  const anchor = ar?.anchors[0];
  const visual = ar?.scene.children.find((child) => child !== anchor?.group);
  if (!anchor?.onTargetUpdate || !visual || visual.children.length !== 1 || anchor.group.children.length !== 0) {
    fail('пробная версия не создала отдельную группу видео');
  } else {
    anchor.group.matrix.makeTranslation(0, 0, -3);
    anchor.onTargetFound();
    anchor.onTargetUpdate();
    ar.renderer.loop(0);
    anchor.group.matrix.makeTranslation(0.1, 0, -3);
    anchor.onTargetUpdate();
    ar.renderer.loop(16);
    const rawX = anchor.group.matrix.elements[12];
    const visualX = visual.matrix.elements[12];
    ar.renderer.loop(32);
    const nextVisualX = visual.matrix.elements[12];
    if (!(rawX === 0.1 && visualX > 0 && visualX < nextVisualX && nextVisualX < rawX && visual.visible)) fail('неверное сглаживание или изменена матрица трекера');
    else ok('пробная стабилизация использует отдельную матрицу и обновляется между измерениями');
    anchor.visible = false;
    anchor.group.visible = false;
    anchor.onTargetLost();
    if (visual.visible) fail('видео осталось видимым после потери фото');
    else ok('пробная стабилизация скрывается при потере фото');
    anchor.visible = true;
    anchor.group.visible = true;
    anchor.group.matrix.makeTranslation(1, 0, -3);
    anchor.onTargetFound();
    anchor.onTargetUpdate();
    if (!visual.visible || Math.abs(visual.matrix.elements[12] - 1) > 1e-8) fail('ошибка повторного обнаружения фото');
    else ok('повторная находка не переносит старую позицию');
    await nodes['#ar-pin'].dispatch('click');
    if (visual.visible) fail('при закреплении старая поза не сброшена');
    else ok('при закреплении старая поза сбрасывается');
  }
}

/* ─────────── сценарий 4: браузер блокирует автозвук ─────────── */
{
  const { nodes } = mountPage({ cameraDenied: false, stabilizationPreview: true, blockSound: true });
  await new Promise((r) => setTimeout(r, 100));
  const anchor = globalThis.window.__ar.anchors[0];
  const video = globalThis.__AR_TEST_VIDEO;
  const button = nodes['#ar-unmute'];
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  await new Promise((r) => setTimeout(r, 0));
  if (!video || !video.paused || video.muted || video.currentTime !== 0 || button.hidden || video.playCalls !== 1) {
    fail('при запрете автозвука ролик должен ждать касания, не воспроизводясь без звука');
  } else ok('при запрете автозвука начало видео не теряется, показана кнопка');
  await button.dispatch('click');
  if (video.paused || video.muted || !button.hidden || !globalThis.__AR_SOUND_UNLOCKED) fail('касание не запускает видео со звуком');
  else ok('касание запускает видео со звуком и скрывает кнопку');
  anchor.visible = false;
  anchor.group.visible = false;
  anchor.onTargetLost();
  if (!video.paused || !button.hidden) fail('потеря фото не остановила видео');
  else ok('при потере фото воспроизведение остановлено');
  anchor.visible = true;
  anchor.group.visible = true;
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  await new Promise((r) => setTimeout(r, 0));
  if (video.paused || video.muted || !button.hidden) fail('после повторного наведения звук не продолжился');
  else ok('после повторного наведения видео продолжает играть со звуком');
}

/* ─────────── сценарий 5: автозвук разрешён ─────────── */
{
  const { nodes } = mountPage({ cameraDenied: false, stabilizationPreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const anchor = globalThis.window.__ar.anchors[0];
  const video = globalThis.__AR_TEST_VIDEO;
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  await new Promise((r) => setTimeout(r, 0));
  if (!video || video.paused || video.muted || !nodes['#ar-unmute'].hidden) fail('разрешённый браузером звук не запустился автоматически');
  else ok('когда браузер разрешает автозвук, видео сразу запускается со звуком');
}

/* Потеря фото, пока браузер ещё запускает звук. */
{
  const { nodes } = mountPage({ cameraDenied: false, stabilizationPreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const anchor = globalThis.window.__ar.anchors[0];
  const video = globalThis.__AR_TEST_VIDEO;
  globalThis.__AR_HOLD_PLAY = true;
  anchor.onTargetFound();
  anchor.visible = false;
  anchor.group.visible = false;
  anchor.onTargetLost();
  globalThis.__AR_RESOLVE_PLAY();
  await new Promise((r) => setTimeout(r, 0));
  if (!video.paused || !nodes['#ar-unmute'].hidden) fail('задержанный запуск продолжил играть после потери фото');
  else ok('задержанный запуск останавливается при потере фото');
}

/* После закрепления пробная камера не проигрывает видео до новой находки. */
{
  const { nodes } = mountPage({ cameraDenied: false, stabilizationPreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const anchor = globalThis.window.__ar.anchors[0];
  const video = globalThis.__AR_TEST_VIDEO;
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  await new Promise((r) => setTimeout(r, 0));
  video.currentTime = 12;
  await nodes['#ar-pin'].dispatch('click');
  nodes['#ar-pinned-video'].currentTime = 15;
  await nodes['#ar-pinned-back'].dispatch('click');
  if (!video.paused || video.currentTime !== 15 || anchor.visible) fail('возврат к камере начал видео до повторного обнаружения');
  else ok('после закрепления видео ждёт плакат и сохраняет время');
  anchor.visible = true;
  anchor.group.visible = true;
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  await new Promise((r) => setTimeout(r, 0));
  if (video.paused || video.currentTime !== 15 || video.muted) fail('после возврата видео не продолжилось со звуком');
  else ok('после возврата видео продолжается с нужного места и со звуком');
}

/* Пробная привязка: видео плоское и меняет позу вместе с изображением цели. */
{
  mountPage({ cameraDenied: false, stabilizationPreview: true, lockedPosePreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const ar = globalThis.window.__ar;
  const anchor = ar.anchors[0];
  const visual = ar.scene.children.find((child) => child !== anchor.group);
  const target = new THREE.Matrix4().compose(new THREE.Vector3(.3, .1, -3), new THREE.Quaternion().setFromEuler(new THREE.Euler(.15, .4, -.2)), new THREE.Vector3(1, 1, 1));
  anchor.group.matrix.copy(target);
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  const mesh = visual.children[0];
  if (!visual.visible || !visual.matrix.elements.every((v, i) => Math.abs(v - target.elements[i]) < 1e-8) ||
      mesh.rotation.x !== 0 || mesh.rotation.y !== 0 || mesh.rotation.z !== 0) {
    fail('пробное видео не лежит в плоскости отслеживаемого плаката');
  } else {
    const before = visual.matrix.clone();
    ar.renderer.loop(0);
    ar.renderer.loop(16);
    if (!before.equals(visual.matrix)) fail('поза переместилась без нового измерения');
    else ok('пробная привязка повторяет позу плаката и не скользит между измерениями');
  }
  anchor.visible = anchor.group.visible = false;
  anchor.onTargetLost();
  if (visual.visible) fail('пробное видео осталось видно после потери цели');
  else ok('при потере плаката пробное видео скрывается');
}

/* Образец: видео целиком внутри плаката и в его собственной плоскости. */
{
  mountPage({ cameraDenied: false, stabilizationPreview: true, surfacePosePreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const ar = globalThis.window.__ar;
  const anchor = ar.anchors[0];
  const visual = ar.scene.children.find((child) => child !== anchor.group);
  const mesh = visual.children[0];
  const posterHeight = 1 / 0.6667;
  if (ar.initArgs.filterBeta !== 200 || mesh.position.z !== 0 || mesh.position.x !== 0 || mesh.position.y !== 0 ||
      mesh.rotation.x !== 0 || mesh.rotation.y !== 0 || mesh.rotation.z !== 0 ||
      mesh.scale.x > 1 + 1e-8 || mesh.scale.y > posterHeight + 1e-8 ||
      Math.abs(mesh.scale.x / mesh.scale.y - 1080 / 1920) > 1e-8 ||
      mesh.material.map.repeat.x !== 1 || mesh.material.map.repeat.y !== 1) {
    fail('видео выходит за плакат, обрезано, изменило пропорции или не находится в его плоскости');
  } else ok('проба: видео целиком в границах и плоскости плаката, фильтр MindAR задан');
}

/* Заполнение: четыре угла плоскости — точно углы плаката; текстура не обрезана. */
{
  mountPage({ cameraDenied: false, stabilizationPreview: true, surfacePosePreview: true, surfaceFillPreview: true });
  await new Promise((r) => setTimeout(r, 100));
  const ar = globalThis.window.__ar;
  const anchor = ar.anchors[0];
  const visual = ar.scene.children.find((child) => child !== anchor.group);
  const mesh = visual.children[0];
  const posterHeight = 1 / 0.6667;
  const video = globalThis.__AR_TEST_VIDEO;
  const checkFit = () => ar.initArgs.filterBeta === 200 && mesh.position.x === 0 && mesh.position.y === 0 && mesh.position.z === 0 &&
    mesh.rotation.x === 0 && mesh.rotation.y === 0 && mesh.rotation.z === 0 &&
    Math.abs(mesh.scale.x - 1) < 1e-8 && Math.abs(mesh.scale.y - posterHeight) < 1e-8 &&
    mesh.material.map.repeat.x === 1 && mesh.material.map.repeat.y === 1 &&
    mesh.material.map.offset.x === 0 && mesh.material.map.offset.y === 0;
  const initial = checkFit();
  video.videoWidth = 1920;
  video.videoHeight = 1080;
  video.dispatch('loadedmetadata');
  if (!initial || !checkFit()) fail('проба не покрывает ровно плакат или кадр обрезан после загрузки метаданных');
  else ok('заполнение: весь кадр без обрезки в границах и плоскости плаката до и после метаданных');
}

/* Для роликов со встроенной музыкой отдельный фоновый плеер не создаётся. */
{
  mountPage({ cameraDenied: false, stabilizationPreview: true, musicEnabled: false });
  await new Promise((r) => setTimeout(r, 100));
  const anchor = globalThis.window.__ar.anchors[0];
  const video = globalThis.__AR_TEST_VIDEO;
  anchor.onTargetFound();
  anchor.onTargetUpdate();
  await new Promise((r) => setTimeout(r, 0));
  if (globalThis.__AR_AUDIOS.length || video.paused || video.muted) fail('ролик не играет со звуком или отдельно запущена музыка');
  else ok('встроенный звук играет без отдельного фонового плеера');
}

console.log(`\n${failed ? '✖' : '✅'} Дымовой тест ${failed ? 'провален' : 'пройден'}\n`);
process.exit(failed ? 1 : 0);
