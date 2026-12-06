// Компиляция AR-меток mind-ar из обычных фото — без сборки проекта и без tfjs-node.
// Использует исходники mind-ar (vendor/mindar/compile-src) и @napi-rs/canvas.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ensureDir } from './lib.mjs';

let compilerPromise = null;

async function loadCompiler() {
  if (compilerPromise) return compilerPromise;
  compilerPromise = (async () => {
    let canvasMod;
    try {
      canvasMod = await import('@napi-rs/canvas');
    } catch {
      throw new Error('не установлена зависимость @napi-rs/canvas — выполните `npm install --omit=dev` в корне репозитория');
    }
    const { createCanvas, loadImage } = canvasMod;
    const base = path.join(ROOT, 'vendor/mindar/compile-src');
    const { CompilerBase } = await import(path.join(base, 'compiler-base.js'));
    const { buildTrackingImageList } = await import(path.join(base, 'image-list.js'));
    const { extractTrackingFeatures } = await import(path.join(base, 'tracker/extract-utils.js'));
    await import(path.join(base, 'detector/kernels/cpu/index.js'));

    class NodeCompiler extends CompilerBase {
      createProcessCanvas(img) {
        return createCanvas(img.width, img.height);
      }

      compileTrack({ progressCallback, targetImages, basePercent }) {
        return new Promise((resolve) => {
          const percentPerImage = (100 - basePercent) / targetImages.length;
          let percent = 0;
          const list = [];
          for (const targetImage of targetImages) {
            const imageList = buildTrackingImageList(targetImage);
            const percentPerAction = percentPerImage / imageList.length;
            const trackingData = extractTrackingFeatures(imageList, () => {
              percent += percentPerAction;
              progressCallback(basePercent + percent);
            });
            list.push(trackingData);
          }
          resolve(list);
        });
      }
    }
    return { NodeCompiler, loadImage };
  })();
  return compilerPromise;
}

/**
 * Собирает AR-метку из фото.
 * @returns {{bytes:number, points:number}}
 */
export async function buildTarget(photoPath, outPath, { id = '' } = {}) {
  const { NodeCompiler, loadImage } = await loadCompiler();
  const img = await loadImage(photoPath);
  const compiler = new NodeCompiler();
  const data = await compiler.compileImageTargets([img], () => {});
  const buffer = compiler.exportData();
  if (!buffer || !buffer.length) throw new Error('компилятор вернул пустой файл');

  // Оценка качества: мало характерных точек — фото будет плохо трекаться
  const points = data?.[0]?.trackingData?.points?.length || data?.[0]?.trackingData?.length || 0;

  ensureDir(path.dirname(outPath));
  fs.writeFileSync(outPath, buffer);
  return { bytes: buffer.length, points };
}
