// Пробная компенсация задержки трекера. Позы измеряются в координатах
// камеры; небольшое прогнозирование помогает не отставать при её движении.
// Без SLAM и датчиков идеальное закрепление не гарантируется.
import * as THREE from '../vendor/three/build/three.module.js';
import { createLockedPoseStabilizer } from './ar-pose-stabilizer-locked.js';

export function createSurfacePoseStabilizer(anchor, scene) {
  const base = createLockedPoseStabilizer(anchor, scene);
  const { group } = base;
  const position = new THREE.Vector3(), previousPosition = new THREE.Vector3();
  const rotation = new THREE.Quaternion(), previousRotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const velocity = new THREE.Vector3(), angularVelocity = new THREE.Vector3();
  const delta = new THREE.Quaternion(), axis = new THREE.Vector3();
  const predicted = new THREE.Vector3(), predictedRotation = new THREE.Quaternion();
  let lastTime = null;

  function reset() {
    base.reset();
    lastTime = null;
    velocity.set(0, 0, 0);
    angularVelocity.set(0, 0, 0);
  }

  function capture(timeMs = performance.now()) {
    if (!anchor.visible || !anchor.group.visible) { reset(); return; }
    if (lastTime !== null && (timeMs <= lastTime || timeMs - lastTime > 250)) reset();
    if (lastTime !== null) {
      previousPosition.copy(position);
      previousRotation.copy(rotation);
    }
    base.capture(timeMs);
    group.matrix.decompose(position, rotation, scale);
    const dt = lastTime === null ? 0 : (timeMs - lastTime) / 1000;
    if (dt > 0 && dt <= .25) {
      const blend = 1 - Math.exp(-dt / .08);
      const rawVelocity = position.clone().sub(previousPosition).multiplyScalar(1 / dt);
      const markerWidth = Math.max(Math.abs(scale.x), 1e-6);
      rawVelocity.clampLength(0, markerWidth * 4);
      velocity.lerp(rawVelocity, blend);
      delta.copy(rotation).multiply(previousRotation.clone().invert()).normalize();
      if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
      const angle = 2 * Math.acos(THREE.MathUtils.clamp(delta.w, -1, 1));
      const sin = Math.sqrt(Math.max(0, 1 - delta.w * delta.w));
      const rawAngular = sin > 1e-8 ? axis.set(delta.x / sin, delta.y / sin, delta.z / sin).multiplyScalar(Math.min(angle / dt, 3)) : axis.set(0, 0, 0);
      angularVelocity.lerp(rawAngular, blend);
    } else {
      velocity.set(0, 0, 0);
      angularVelocity.set(0, 0, 0);
    }
    lastTime = timeMs;
    step(timeMs);
  }

  function step(timeMs) {
    if (lastTime === null || !group.visible || !Number.isFinite(timeMs)) return;
    const age = Math.max(0, (timeMs - lastTime) / 1000);
    // Ограничиваем прогноз: при остановке измерений нельзя бесконечно плыть.
    const lead = .025 + Math.min(age, .05);
    const markerWidth = Math.max(Math.abs(scale.x), 1e-6);
    const v = velocity.length();
    const omega = angularVelocity.length();
    predicted.copy(position);
    if (v > markerWidth * .04) predicted.addScaledVector(velocity, lead);
    predictedRotation.copy(rotation);
    if (omega > .05) {
      axis.copy(angularVelocity).multiplyScalar(1 / omega);
      delta.setFromAxisAngle(axis, omega * lead);
      predictedRotation.premultiply(delta).normalize();
    }
    group.matrix.compose(predicted, predictedRotation, scale);
    group.matrixWorldNeedsUpdate = true;
  }
  return { group, capture, step, reset };
}
