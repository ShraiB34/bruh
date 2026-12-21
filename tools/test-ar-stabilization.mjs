#!/usr/bin/env node
// Математический тест сглаживания на синтетических позах, не проверка камеры.
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/build/three.module.js';
import { createPoseStabilizer } from '../assets/ar-pose-stabilizer.js';

const { Vector3, Quaternion, Euler, Matrix4, Group } = THREE;
const make = () => {
  const anchor = { visible: true, group: new Group() };
  const scene = new Group();
  const filter = createPoseStabilizer(anchor, scene);
  const measure = (x, angle = 0, size = 1) => {
    anchor.group.matrix.compose(new Vector3(x, 0, -3), new Quaternion().setFromEuler(new Euler(0, angle, 0)), new Vector3(size, size, size));
    const raw = anchor.group.matrix.clone();
    filter.capture();
    assert.deepEqual(anchor.group.matrix.elements, raw.elements, 'поза MindAR не должна изменяться');
  };
  const position = () => new Vector3().setFromMatrixPosition(filter.group.matrix);
  return { anchor, filter, measure, position };
};

// Типичное дрожание: 20 измерений в секунду, 60 кадров экрана.
{
  const s = make();
  let rawEnergy = 0, filteredEnergy = 0, n = 0;
  for (let frame = 0; frame < 360; frame++) {
    if (frame % 3 === 0) {
      const x = (Math.floor(frame / 3) % 2 ? 1 : -1) * 0.012;
      s.measure(x, x * 2);
    }
    s.filter.step(frame * (1000 / 60));
    if (frame > 60) {
      rawEnergy += 0.012 ** 2;
      filteredEnergy += s.position().x ** 2;
      n++;
    }
  }
  const ratio = Math.sqrt(filteredEnergy / rawEnergy);
  assert.ok(ratio < 0.5, `дрожание должно заметно уменьшаться, осталось ${ratio}`);
  console.log(`✔ синтетическая дрожь: ${Math.round(ratio * 100)}% исходной амплитуды (${n} кадров)`);
}

// Намеренное движение: цель остаётся сохранённой между измерениями и фильтр
// догоняет её; проверяем оба диапазона частоты кадров и быстрое движение.
for (const fps of [30, 60, 120]) {
  const s = make();
  s.measure(0);
  s.filter.step(0);
  s.measure(0.5, 0.2, 1.2);
  for (let i = 1; i <= Math.round(fps * 0.5); i++) s.filter.step(i * 1000 / fps);
  assert.ok(Math.abs(s.position().x - 0.5) < 0.01, `отставание при ${fps} FPS`);
  console.log(`✔ движение и сохранение цели при ${fps} FPS`);
}

// При потере видео исчезает, а при повторной находке не летит со старого места.
{
  const s = make();
  s.measure(0);
  s.filter.step(10);
  s.anchor.visible = false;
  s.anchor.group.visible = false;
  s.filter.capture();
  assert.equal(s.filter.group.visible, false);
  s.anchor.visible = true;
  s.anchor.group.visible = true;
  s.measure(2, 0.4);
  assert.equal(s.filter.group.visible, true);
  assert.ok(Math.abs(s.position().x - 2) < 1e-9, 'повторная находка должна показываться на новой позиции');
  s.filter.reset();
  assert.equal(s.filter.group.visible, false);
  console.log('✔ потеря, повторное обнаружение и сброс');
}

// Плоская геометрия: преобразование не вводит наклон или деформацию,
// разложение и сборка сохраняют позицию, ориентацию и масштаб.
{
  const s = make();
  s.measure(0.2, 0.3, 1.4);
  const expected = new Matrix4().copy(s.anchor.group.matrix);
  assert.ok(expected.elements.every((v, i) => Math.abs(v - s.filter.group.matrix.elements[i]) < 1e-8));
  console.log('✔ поза и плоскость плаката сохраняются');
}
