// Сглаживаем позу для показа, не изменяя матрицу, которую обновляет MindAR.
// Положение, поворот и масштаб фильтруются отдельно: видео остаётся плоским.
import * as THREE from '../vendor/three/build/three.module.js';

export function createPoseStabilizer(anchor, scene) {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.visible = false;
  scene.add(group);

  const targetPosition = new THREE.Vector3();
  const targetRotation = new THREE.Quaternion();
  const targetScale = new THREE.Vector3(1, 1, 1);
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3(1, 1, 1);
  let ready = false;
  let lastTime = null;

  function reset() {
    ready = false;
    lastTime = null;
    group.visible = false;
  }

  // MindAR вызывает эту функцию при каждом новом измерении, а не на каждом
  // кадре экрана. Между измерениями цель сохраняется, пока фильтр её догоняет.
  function capture() {
    if (!anchor.visible || !anchor.group.visible) {
      reset();
      return;
    }
    anchor.group.matrix.decompose(targetPosition, targetRotation, targetScale);
    if (!ready) {
      position.copy(targetPosition);
      rotation.copy(targetRotation);
      scale.copy(targetScale);
      ready = true;
      lastTime = null;
      group.matrix.compose(position, rotation, scale);
      group.matrixWorldNeedsUpdate = true;
    }
    group.visible = true;
  }

  function step(timeMs) {
    if (!ready || !group.visible || !Number.isFinite(timeMs)) return;
    if (lastTime === null || timeMs <= lastTime || timeMs - lastTime > 600) {
      lastTime = timeMs;
      return;
    }
    const dt = Math.min((timeMs - lastTime) / 1000, 0.1);
    lastTime = timeMs;
    // Размер нормирован на ширину плаката: один и тот же фильтр работает
    // и рядом с фото, и чуть дальше от него.
    const width = Math.max(Math.abs(targetScale.x), 1e-6);
    const translation = position.distanceTo(targetPosition) / width;
    const angle = rotation.angleTo(targetRotation);
    const scaleChange = scale.distanceTo(targetScale) / (width * Math.sqrt(3));
    const motion = Math.max(translation, angle * 0.7, scaleChange);
    const responsiveness = THREE.MathUtils.clamp((motion - 0.015) / 0.10, 0, 1);
    // Малое колебание гасим сильнее, а при заметном движении догоняем быстрее.
    const tau = 0.20 - 0.14 * responsiveness;
    const alpha = 1 - Math.exp(-dt / tau);
    position.lerp(targetPosition, alpha);
    rotation.slerp(targetRotation, alpha);
    scale.lerp(targetScale, alpha);
    group.matrix.compose(position, rotation, scale);
    group.matrixWorldNeedsUpdate = true;
  }

  return { group, capture, step, reset };
}
