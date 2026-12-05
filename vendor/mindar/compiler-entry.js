// Точка входа для сборки браузерного компилятора mind-ar (см. tools/build-compiler.mjs)
import { CompilerBase } from './compile-src/compiler-base.js';
import { buildTrackingImageList } from './compile-src/image-list.js';
import { extractTrackingFeatures } from './compile-src/tracker/extract-utils.js';
import './compile-src/detector/kernels/cpu/index.js';

class OfflineCompiler extends CompilerBase {
  createProcessCanvas(img) {
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    return canvas;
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

export async function compileTarget(image, onProgress = () => {}) {
  const compiler = new OfflineCompiler();
  await compiler.compileImageTargets([image], onProgress);
  return compiler.exportData();
}
