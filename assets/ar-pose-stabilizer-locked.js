// Эксперимент: обновляем позу только при новом измерении MindAR, а не
// догоняем её на каждом кадре экрана. Так изображение не «плывёт» между
// кадрами камеры. Быстрый поворот пропускаем почти сразу; мелкую дрожь гасим.
import * as THREE from '../vendor/three/build/three.module.js';

export function createLockedPoseStabilizer(anchor, scene) {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.visible = false;
  scene.add(group);

  const targetPosition = new THREE.Vector3();
  const targetRotation = new THREE.Quaternion();
  const targetScale = new THREE.Vector3();
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  let ready = false;
  let lastTime = null;

  function reset() {
    ready = false;
    lastTime = null;
    group.visible = false;
  }

  function capture(timeMs = performance.now()) {
    if (!anchor.visible || !anchor.group.visible) {
      reset();
      return;
    }
    anchor.group.matrix.decompose(targetPosition, targetRotation, targetScale);
    const dt = lastTime === null ? 0 : (timeMs - lastTime) / 1000;
    if (!ready || !Number.isFinite(dt) || dt <= 0 || dt > 0.6) {
      position.copy(targetPosition);
      rotation.copy(targetRotation);
      scale.copy(targetScale);
      ready = true;
    } else {
      const width = Math.max(Math.abs(targetScale.x), 1e-6);
      const translation = position.distanceTo(targetPosition) / width;
      const angle = rotation.angleTo(targetRotation);
      const size = scale.distanceTo(targetScale) / (width * Math.sqrt(3));
      const motion = Math.max(translation, angle * 0.8, size);
      const response = THREE.MathUtils.smoothstep(motion, 0.012, 0.07);
      const tau = THREE.MathUtils.lerp(0.18, 0.008, response);
      const alpha = 1 - Math.exp(-Math.min(dt, 0.2) / tau);
      position.lerp(targetPosition, alpha);
      rotation.slerp(targetRotation, alpha);
      scale.lerp(targetScale, alpha);
    }
    lastTime = timeMs;
    group.matrix.compose(position, rotation, scale);
    group.matrixWorldNeedsUpdate = true;
    group.visible = true;
  }

  // Пока нет нового кадра трекера, оставляем изображение на месте.
  function step() {}
  return { group, capture, step, reset };
}
