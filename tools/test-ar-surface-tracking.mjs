#!/usr/bin/env node
// Геометрическая модель, включающая настоящий фильтр MindAR. Это не тест
// распознавания постера и не заменяет проверку на реальном телефоне.
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/build/three.module.js';
import { O as MindARFilter } from '../vendor/mind-ar/dist/ui-fBadYuor.js';
import { createLockedPoseStabilizer } from '../assets/ar-pose-stabilizer-locked.js';
import { createSurfacePoseStabilizer } from '../assets/ar-pose-stabilizer-surface.js';

const { Vector3, Quaternion, Euler, Matrix4, Group, PerspectiveCamera } = THREE;
const width = 1024, height = 1536;
const post = new Matrix4().compose(new Vector3(width / 2, height / 2, 0), new Quaternion(), new Vector3(width, width, width));
const postInverse = post.clone().invert();
const posterWorld = new Matrix4().compose(new Vector3(0, 0, -3 * width), new Quaternion().setFromEuler(new Euler(.08, .12, .03)), new Vector3(width, width, width));
const camera = new PerspectiveCamera(50, 1, 0.1, 100);
camera.updateProjectionMatrix();
const corners = [[-.5, -.75], [.5, -.75], [.5, .75], [-.5, .75]];

function cameraPose(seconds, moving) {
  const p = moving ? Math.max(0, Math.min(seconds / 1.5, 1)) : 0;
  return new Matrix4().compose(
    new Vector3(.38 * width * p, -.08 * width * p, .08 * width * p),
    new Quaternion().setFromEuler(new Euler(.18 * p, -.28 * p, .2 * p)),
    new Vector3(1, 1, 1),
  );
}
function truePose(time, moving) { return cameraPose(time, moving).invert().multiply(posterWorld); }
function meanError(beta, fps, moving, noise = 0, delay = 0) {
  const upstream = new MindARFilter({ minCutOff: .001, beta });
  const anchor = { visible: true, group: new Group() };
  const filter = (beta === 6 ? createLockedPoseStabilizer : createSurfacePoseStabilizer)(anchor, new Group());
  let error = 0, n = 0;
  for (let i = 0; i <= fps * 3; i++) {
    const time = i / fps;
    // Как в MindAR: фильтр обрабатывает матрицу до postMatrix, у которой
    // поворот выражен в единицах, а перенос — в пикселях исходной метки.
    const measurement = truePose(time, moving).multiply(postInverse);
    if (noise) {
      const p = new Vector3(), q = new Quaternion(), s = new Vector3();
      measurement.decompose(p, q, s);
      const sign = i % 2 ? 1 : -1;
      q.multiply(new Quaternion().setFromEuler(new Euler(sign * noise, -sign * noise, sign * noise)));
      measurement.compose(p, q, s);
    }
    const filtered = new Matrix4().fromArray(upstream.filter(time * 1000, measurement.elements));
    anchor.group.matrix.copy(filtered).multiply(post);
    filter.capture(time * 1000);
    if (time < .3) continue;
    // Трекер выдаёт результат кадра с задержкой; фон камеры уже показывает
    // более поздний момент. Это тоже влияет на кажущееся «приклеивание».
    const truth = truePose(time + delay, moving);
    for (const [x, y] of corners) {
      const corner = new Vector3(x, y, 0);
      const expected = corner.clone().applyMatrix4(truth).multiplyScalar(1 / width).project(camera);
      const actual = corner.clone().applyMatrix4(filter.group.matrix).multiplyScalar(1 / width).project(camera);
      error += expected.distanceToSquared(actual);
      n++;
    }
  }
  return Math.sqrt(error / n);
}
for (const fps of [10, 20, 30]) {
  // Реальная задержка неизвестна: 25 мс и 50 мс здесь только два сценария.
  for (const delay of [.025, .05]) {
    const previous = meanError(6, fps, true, 0, delay);
    const experimental = meanError(200, fps, true, 0, delay);
    assert.ok(experimental < previous * .8, `задержка ${delay} c при ${fps} измерениях/с: ${experimental} против ${previous}`);
  }
  const zeroDelay = meanError(200, fps, true, 0, 0);
  const noise = meanError(200, fps, false, .006, 0);
  assert.ok(zeroDelay < .02, `чрезмерный прогноз при нулевой задержке: ${zeroDelay}`);
  assert.ok(noise < .003, `слишком большая синтетическая дрожь: ${noise}`);
  console.log(`✔ MindAR и движение камеры: ${fps} измерений/с, задержки 25/50 мс; нулевая задержка и шум ограничены`);
}

// Прогноз ограничен во времени; после потери и паузы нет старой скорости.
{
  const anchor = { visible: true, group: new Group() };
  const filter = createSurfacePoseStabilizer(anchor, new Group());
  const at = (x) => new Matrix4().compose(new Vector3(x, 0, -3), new Quaternion(), new Vector3(1, 1, 1));
  anchor.group.matrix.copy(at(0)); filter.capture(0);
  anchor.group.matrix.copy(at(.03)); filter.capture(50);
  filter.step(250);
  const first = filter.group.matrix.clone();
  filter.step(2000);
  assert.deepEqual(filter.group.matrix.elements, first.elements, 'прогноз не должен продолжаться бесконечно');
  anchor.visible = anchor.group.visible = false;
  filter.capture(2050);
  assert.equal(filter.group.visible, false);
  anchor.visible = anchor.group.visible = true;
  anchor.group.matrix.copy(at(.8)); filter.capture(2100);
  assert.ok(filter.group.matrix.elements.every((v, i) => Math.abs(v - anchor.group.matrix.elements[i]) < 1e-8), 'при повторной находке нельзя использовать старую скорость');
  console.log('✔ прогноз ограничен; сброс и повторное обнаружение');
}
