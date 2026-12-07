#!/usr/bin/env node
// Дымовой тест AR-кода без камеры и без браузера.
//  node tools/verify-ar.mjs
//
// Собирает assets/ar-viewer.js в один бандл (esbuild) и запускает в мок-окружении браузера,
// где getUserMedia сразу отказывает. Проверяем самое важное:
//   1) весь код (three.js + mind-ar) собирается и пути импортов верны;
//   2) экран «Запускаем камеру» скрывается при ошибке;
//   3) пользователю показывается понятное сообщение, а не пустой экран.
import path from 'node:path';
import { ROOT } from './lib.mjs';
import * as esbuild from 'esbuild';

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

// Шаг 2: тот же код, но mind-ar подменён заглушкой (настоящий WebGL в Node не поднять),
// чтобы проверить обработку отказа камеры и тексты сообщений.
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
            this.renderer = { render: noop, setAnimationLoop: noop, domElement: { style: {} } };
            this.scene = { add: noop };
            this.camera = {};
          }
          addAnchor() {
            return { group: { add: noop }, onTargetFound: null, onTargetLost: null };
          }
          async start() {
            const err = new Error('Permission denied');
            err.name = 'NotAllowedError';
            throw err;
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
const log = [];
const el = () => {
  const classes = new Set();
  const node = {
    children: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    get className() {
      return [...classes].join(' ');
    },
    hasClass: (c) => classes.has(c),
    innerHTML: '',
    textContent: '',
    style: {},
    hidden: false,
    width: 0,
    height: 0,
    clientWidth: 390,
    clientHeight: 844,
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getContext: () => null,
    play: () => Promise.resolve(),
    pause() {},
  };
  return node;
};

const nodes = {
  '#ar-config': Object.assign(el(), {
    textContent: JSON.stringify({
      id: 'bell',
      title: 'Тест',
      video: '../../media/video/bell.mp4',
      target: '../../content/targets/bell.mind',
      hasTarget: true,
      aspect: 0.6667,
      filterBeta: 6,
      smoothing: 0.22,
    }),
  }),
  '#ar-container': Object.assign(el(), { parentElement: { insertBefore() {}, appendChild() {} }, ownerDocument: null }),
  '#ar-message': el(),
  '#ar-loading': Object.assign(el(), { classList: el().classList }),
  '#ar-status': el(),
  '#ar-status-text': el(),
  '#ar-hint': el(),
  '#ar-help': el(),
};

const denied = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });

globalThis.window = {
  AR_AUTO_REDIRECT: true,
  addEventListener: (name, fn) => {
    if (name === 'pagehide') globalThis.__pagehide = fn;
  },
};
globalThis.document = {
  documentElement: { style: {} },
  createElementNS: (ns, tag) => {
    const n = el();
    n.tagName = String(tag).toUpperCase();
    n.getContext = (type) => (type === 'webgl2' || type === 'webgl' ? { getExtension: () => null } : null);
    return n;
  },
  querySelector: (sel) => nodes[sel] || null,
  getElementById: (id) => nodes[`#${id}`] || null,
  createElement: (tag) => {
    const n = el();
    n.tagName = tag.toUpperCase();
    if (tag === 'template') {
      const inner = el();
      Object.defineProperty(n, 'content', { value: { firstChild: inner } });
      Object.defineProperty(n, 'innerHTML', { set() {}, get: () => '' });
    }
    if (tag === 'canvas') n.getContext = (type) => (type === 'webgl2' || type === 'webgl' ? { getExtension: () => null } : null);
    return n;
  },
  getElementsByTagName: () => [globalThis.document.body],
  querySelectorAll: () => [],
  addEventListener() {},
  body: { appendChild() {} },
  head: { appendChild() {} },
  hidden: false,
};
globalThis.location = { protocol: 'https:', hostname: 'example.test', replace: () => {} };
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { mediaDevices: { getUserMedia: () => Promise.reject(denied) } },
});
globalThis.HTMLCanvasElement = class {};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.self = globalThis.window;

// WebGL2 «есть», чтобы код дошёл до старта камеры
document.createElement = ((orig) => (tag) => {
  const n = orig(tag);
  if (tag === 'canvas') n.getContext = (type) => (type === 'webgl2' ? {} : null);
  return n;
})(document.createElement);

let failed = false;
const fail = (msg) => {
  failed = true;
  console.error(`  ✖ ${msg}`);
};
const ok = (msg) => console.log(`  ✔ ${msg}`);

console.log('\n🧪 Дымовой тест AR-кода\n');
ok('все импорты (three.js, mind-ar, вьюер) разрешаются и собираются в бандл');

try {
  // eslint-disable-next-line no-new-func
  new Function(code)();
} catch (err) {
  fail(`код упал при загрузке: ${err?.message || err}`);
}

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

// стабильность: значения из конфига должны доехать до трекера, а сглаживание — работать
const ar = globalThis.window.__ar;
if (!ar) fail('AR-объект не создан');
else {
  if (ar.initArgs?.filterBeta !== 6) fail(`filterBeta не передан в трекер (${ar.initArgs?.filterBeta})`);
  else ok('стабильность: filterBeta = 6 передана в трекер');
}

console.log(`\n${failed ? '✖' : '✅'} Дымовой тест ${failed ? 'провален' : 'пройден'}\n`);
process.exit(failed ? 1 : 0);
