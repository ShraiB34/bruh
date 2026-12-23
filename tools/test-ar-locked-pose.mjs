#!/usr/bin/env node
// Синтетические тесты; не заменяют проверку реальной камеры телефона.
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/build/three.module.js';
import { createLockedPoseStabilizer } from '../assets/ar-pose-stabilizer-locked.js';
import { createPoseStabilizer } from '../assets/ar-pose-stabilizer.js';

function make(factory) {
  const anchor = { visible: true, group: new THREE.Group() };
  const filter = factory(anchor, new THREE.Group());
  function capture(matrix, time) {
    anchor.group.matrix.copy(matrix);
    filter.capture(time);
    assert.deepEqual(anchor.group.matrix.elements, matrix.elements, 'матрица трекера должна остаться нетронутой');
  }
  return { anchor, filter, capture };
}
const pose = (x, y, z, rx, ry, rz, scale = 1) => new THREE.Matrix4().compose(
  new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(scale, scale, scale),
);
const translationX = (s) => new THREE.Vector3().setFromMatrixPosition(s.filter.group.matrix).x;

// Шум наблюдений при неподвижном телефоне и неизменной поверхности.
{
  const s = make(createLockedPoseStabilizer);
  let sum = 0, n = 0;
  s.capture(pose(0, 0, -3, 0, 0, 0), 0);
  for (let i = 1; i <= 160; i++) {
    const noise = (i % 2 ? 1 : -1) * 0.012;
    s.capture(pose(noise, 0, -3, 0, noise * 2, 0), i * 50);
    if (i > 20) { sum += translationX(s) ** 2; n++; }
  }
  const ratio = Math.sqrt(sum / n) / 0.012;
  assert.ok(ratio < 0.45, `дрожание не уменьшилось: ${ratio}`);
  console.log(`✔ неподвижный плакат: дрожание ${Math.round(ratio * 100)}% от исходного`);
}

// Плоскость плаката наблюдается через движущуюся и поворачивающуюся камеру.
// Сравниваем углы наложения и истинной плоскости в перспективе на каждом
// измерении. Это модель, а не запись с настоящего телефона.
{
  const old = make(createPoseStabilizer);
  const locked = make(createLockedPoseStabilizer);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.updateProjectionMatrix();
  const marker = pose(0, 0, -3, 0.08, 0.15, 0);
  const corners = [[-.5, -.7], [.5, -.7], [.5, .7], [-.5, .7]];
  let oldError = 0, newError = 0;
  for (let frame = 0; frame <= 90; frame++) {
    const t = frame / 60;
    if (frame % 3 === 0) {
      const progress = Math.min(t / 1.0, 1);
      const cam = pose(0.42 * progress, -0.1 * progress, 0.05 * progress, 0.12 * progress, -0.3 * progress, 0.16 * progress);
      const measured = new THREE.Matrix4().copy(cam).invert().multiply(marker);
      old.capture(measured, t * 1000);
      locked.capture(measured, t * 1000);
    }
    old.filter.step(t * 1000);
    locked.filter.step(t * 1000);
    if (frame % 3 !== 0 || frame === 0 || t > 1.0) continue;
    for (const [x, y] of corners) {
      const p = new THREE.Vector3(x, y, 0);
      const truth = p.clone().applyMatrix4(locked.anchor.group.matrix).project(camera);
      const previous = p.clone().applyMatrix4(old.filter.group.matrix).project(camera);
      const current = p.clone().applyMatrix4(locked.filter.group.matrix).project(camera);
      oldError += truth.distanceToSquared(previous);
      newError += truth.distanceToSquared(current);
    }
  }
  assert.ok(newError < oldError * 0.4, `слишком сильное отставание: ${newError} / ${oldError}`);
  console.log(`✔ синтетическое движение и поворот камеры: ошибка на измерениях ${Math.round(Math.sqrt(newError / oldError) * 100)}% от прежней`);
}

// Нет самопроизвольного движения между измерениями; точная поза после потери.
{
  const s = make(createLockedPoseStabilizer);
  const first = pose(0, 0, -3, 0.1, -0.3, 0.2);
  s.capture(first, 0);
  assert.ok(s.filter.group.matrix.elements.every((v, i) => Math.abs(v - first.elements[i]) < 1e-8));
  s.capture(pose(0.04, 0, -3, 0.15, -0.28, 0.2), 50);
  const before = s.filter.group.matrix.clone();
  for (let i = 1; i < 8; i++) s.filter.step(50 + i * 5);
  assert.deepEqual(s.filter.group.matrix.elements, before.elements, 'поза не должна скользить между кадрами трекера');
  s.anchor.visible = false;
  s.anchor.group.visible = false;
  s.capture(first, 100);
  assert.equal(s.filter.group.visible, false);
  s.anchor.visible = s.anchor.group.visible = true;
  const next = pose(0.7, 0.2, -2.5, -0.2, 0.4, 0.1);
  s.capture(next, 150);
  assert.ok(s.filter.group.matrix.elements.every((v, i) => Math.abs(v - next.elements[i]) < 1e-8));
  s.filter.reset();
  assert.equal(s.filter.group.visible, false);
  console.log('✔ плоскость, отсутствие скольжения между кадрами и повторное обнаружение');
}
