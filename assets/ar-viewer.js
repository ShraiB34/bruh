// AR-вьюер: камера -> распознавание фото -> видео «в воздухе» над фото.
// Библиотеки лежат локально в vendor/, внешний CDN не нужен.
// Пути относительные — работают и в корне домена, и в подпапке.
import * as THREE from '../vendor/three/build/three.module.js';
import { MindARThree } from '../vendor/mind-ar/dist/mindar-image-three.js';
import { createPoseStabilizer } from './ar-pose-stabilizer.js';
import { createLockedPoseStabilizer } from './ar-pose-stabilizer-locked.js';
import { createSurfacePoseStabilizer } from './ar-pose-stabilizer-surface.js';

const $ = (sel, root = document) => root.querySelector(sel);
const clamp = (v, min, max) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : min);

function readConfig() {
  const el = $('#ar-config');
  if (!el) return null;
  try {
    return JSON.parse(el.textContent);
  } catch (err) {
    console.error('Не удалось прочитать конфиг AR', err);
    return null;
  }
}

const config = readConfig();
const cfgId = config?.id || '';

function showMessage(html) {
  const box = $('#ar-message');
  if (!box) return;
  box.innerHTML = `<div class="ar-message-card">${html}</div>`;
  box.classList.add('show');
  // экран «Запускаем камеру» больше не нужен — иначе он висит под сообщением
  document.getElementById('ar-loading')?.classList.add('hidden');
}

/** Человеческое объяснение ошибки камеры по её имени. */
function cameraReason(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return (
      '<p>Браузер не дал доступ к камере для этого сайта.</p>' +
      '<p style="font-size:13px">iPhone (Safari): нажмите «aA» слева от адреса → «Настройки веб-сайта» → Камера → «Разрешить», затем перезагрузите страницу.<br>' +
      'Android (Chrome): нажмите на замок слева от адреса → «Разрешения» → Камера → «Разрешить», затем перезагрузите.</p>'
    );
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return '<p>Браузер не нашёл камеру на этом устройстве.</p>';
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '<p>Камеру уже занимает другое приложение. Закройте его и перезагрузите страницу.</p>';
  }
  if (name === 'OverconstrainedError') return '<p>Камера не поддерживает нужный режим. Попробуйте другую камеру или другой браузер.</p>';
  return '<p>Разрешите доступ к камере в настройках браузера и перезагрузите страницу.</p>';
}

function isSecure() {
  return location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
}

function supportsAR() {
  let webgl2 = false;
  try {
    webgl2 = !!document.createElement('canvas').getContext('webgl2');
  } catch {
    webgl2 = false;
  }
  return isSecure() && !!navigator.mediaDevices?.getUserMedia && webgl2;
}

function fallbackCard(reason) {
  const page = cfgId ? `../../c/${encodeURIComponent(cfgId)}/` : '../../';
  return `${reason ? `<p>${reason}</p>` : ''}
    <a class="btn btn-accent btn-block" href="${page}">Открыть видео без камеры</a>
    <a class="btn btn-ghost btn-block" href="../../">Все карточки</a>`;
}

function escapeId(id) {
  return String(id).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setStatus(found) {
  const badge = $('#ar-status');
  const text = $('#ar-status-text');
  badge?.classList.toggle('detected', found);
  if (text) text.textContent = found ? 'Фото найдено' : 'Ищу фото в кадре';
}

function buildVideoPlane(anchor, cfg) {
  const video = document.createElement('video');
  video.src = cfg.video;
  if (cfg.poster) video.poster = cfg.poster;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('preload', 'auto');
  video.loop = !!cfg.loop;
  video.muted = cfg.muted !== false;
  video.controls = false;
  video.setAttribute('aria-label', cfg.title || 'Видео');
  video.style.position = 'fixed';
  video.style.width = '1px';
  video.style.height = '1px';
  video.style.opacity = '0';
  video.style.pointerEvents = 'none';
  video.style.left = '0';
  video.style.top = '0';
  document.body.appendChild(video);

  const texture = new THREE.VideoTexture(video);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  // ВАЖНО: видео уже в sRGB, а рендерер (mind-ar) выдаёт кадр тоже в sRGB.
  // Если пометить текстуру как линейную, three применит лишнее linear→sRGB:
  // тени выцветают, и в них вылезает зелёный шум сжатия — заметнее всего в начале,
  // на тёмном костюме. Помечаем текстуру как sRGB: декод sRGB→linear и обратный
  // энкод гасят друг друга, картинка выходит ровно как в исходном видео.
  if (THREE.sRGBEncoding !== undefined) texture.encoding = THREE.sRGBEncoding;
  else if (THREE.SRGBColorSpace !== undefined) texture.colorSpace = THREE.SRGBColorSpace;

  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    toneMapped: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.visible = false;

  // Координаты mind-ar: 1 единица = ШИРИНА фото (не высота).
  // Значит фото занимает прямоугольник 1 × (1/aspect).
  const markerAspect = cfg.aspect > 0 ? cfg.aspect : 3 / 4;
  const photoW = 1;
  const photoH = photoW / markerAspect;

  const presentation = cfg.presentation === 'screen' ? 'screen' : 'flat';
  const fit = cfg.fit === 'contain' ? 'contain' : 'cover';
  // 1.0 — ровно по фото; больше — чуть крупнее
  const scale = cfg.scale > 0 ? cfg.scale : 1;

  const layout = () => {
    const videoAspect =
      video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : cfg.videoAspect > 0 ? cfg.videoAspect : 16 / 9;
    const targetW = photoW * scale;
    const targetH = photoH * scale;

    let width;
    let height;

    if (cfg.surfaceFillPreview && presentation === 'flat') {
      // Дословно весь кадр на площади плаката: без обрезки и полей. При
      // разных пропорциях кадра и плаката изображение слегка растягивается.
      width = photoW;
      height = photoH;
    } else if (presentation === 'screen') {
      // видео «экраном», по ширине фото, с сохранением пропорций видео
      width = targetW;
      height = width / videoAspect;
    } else if (fit === 'contain') {
      // видео целиком внутри плаката (по краям могут остаться поля)
      width = targetW;
      height = width / videoAspect;
      if (height > targetH) {
        height = targetH;
        width = height * videoAspect;
      }
    } else {
      // видео закрывает плакат целиком, лишнее обрезается по краям.
      // Видео обычно шире плаката: срезаем по 1% с краёв — незаметно,
      // зато остаётся запас на неточность трекинга.
      const bleed = 1.02;
      height = targetH * bleed;
      width = height * videoAspect;
      if (width < targetW * bleed) {
        width = targetW * bleed;
        height = width / videoAspect;
      }
    }

    mesh.scale.set(width, height, 1);

    if (presentation === 'screen') {
      const tilt = 0.32;
      mesh.rotation.set(-Math.PI / 2 + tilt, 0, 0);
      mesh.position.set(0, (photoH / 2) * Math.cos(tilt) + 0.02, 0.02);
    } else {
      // строго в плоскости плаката, чуть впереди — «ожившая картина»
      mesh.rotation.set(0, 0, 0);
      mesh.position.set(0, cfg.surfaceFillPreview ? 0 : cfg.offsetY ? cfg.offsetY * photoH : 0, cfg.surfacePosePreview ? 0 : 0.01);
    }
  };
  layout();
  video.addEventListener('loadedmetadata', layout);

  anchor.group.add(mesh);

  return { video, mesh, layout };
}

async function start() {
  if (!config) {
    showMessage(
      '<h2>Нет данных для AR</h2><p>Страница открыта без конфигурации карточки.</p><a class="btn btn-accent btn-block" href="../../">На главную</a>',
    );
    return;
  }

  if (config.hasTarget === false) {
    if (window.AR_AUTO_REDIRECT !== false) {
      location.replace(`../../c/${encodeURIComponent(cfgId)}/`);
      return;
    }
    showMessage(
      `<h2>AR-метка ещё не собрана</h2><p>Для этого фото не сгенерирован файл <span class="mono">content/targets/${escapeId(cfgId)}.mind</span>. <a href="/make/">Соберите его в браузере</a> или выполните <span class="mono">npm run build:targets</span>.</p>${fallbackCard('Пока можно посмотреть видео как обычную страницу.')}`,
    );
    return;
  }

  if (!supportsAR()) {
    const reason = isSecure()
      ? 'Браузер не поддерживает WebGL2 или камеру. Откройте страницу в Safari (iOS) или Chrome (Android).'
      : 'Страница открыта без HTTPS — камера в браузере недоступна.';
    const auto = window.AR_AUTO_REDIRECT !== false;
    if (auto) {
      location.replace(`../../c/${encodeURIComponent(cfgId)}/`);
      return;
    }
    showMessage(`<h2>Камера недоступна</h2>${fallbackCard(reason)}`);
    return;
  }

  // Стабильность: у mind-ar по умолчанию beta = 1000, и фильтр почти не сглаживает —
  // любая дрожь рук считается «быстрым движением» и проходит насквозь.
  // beta 6 — плавно идёт за рукой, но дрожь гасит (проверено расчётом alpha).
  const mindarThree = new MindARThree({
    container: $('#ar-container'),
    imageTargetSrc: config.target,
    maxTrack: 1,
    uiLoading: 'no',
    uiScanning: 'yes',
    uiError: 'no',
    filterMinCF: config.filterMinCF ?? 0.001,
    filterBeta: config.filterBeta ?? 6,
    warmupTolerance: config.warmupTolerance ?? 5,
    missTolerance: config.missTolerance ?? 5,
  });
  window.__ar = mindarThree;

  const { renderer, scene, camera } = mindarThree;
  const anchor = mindarThree.addAnchor(0);
  // В пробной версии изображение рисуется отдельной группой: матрица MindAR
  // остаётся нетронутой, а промежуточные кадры догоняют последнее измерение.
  const stabilizer = config.surfacePosePreview
    ? createSurfacePoseStabilizer(anchor, scene)
    : config.lockedPosePreview ? createLockedPoseStabilizer(anchor, scene)
      : config.stabilizationPreview ? createPoseStabilizer(anchor, scene) : null;
  if (stabilizer) anchor.onTargetUpdate = () => stabilizer.capture();
  const { video, mesh, layout } = buildVideoPlane(stabilizer || anchor, config);

  let playing = false;
  let isPinned = false;
  let playAttempt = 0;

  // ── Фоновая музыка ────────────────────────────────────────────────────
  // Отдельный <audio>, а не дорожка внутри видео: так её легко приглушить,
  // плавно ввести и зациклить независимо от длины ролика.
  const musicVolume = clamp(Number(config.musicVolume ?? 0.08), 0, 1);
  const musicFade = clamp(Number(config.musicFade ?? 1.5), 0, 10) * 1000;
  const music = config.music ? new Audio(config.music) : null;
  let musicOn = false;
  let musicTimer = null;

  /** Плавно поднять громкость музыки от 0 до рабочей. */
  const fadeInMusic = () => {
    if (!music || musicOn) return;
    musicOn = true;
    music.volume = 0;
    music.currentTime = music.currentTime || 0;
    music.play().catch((err) => {
      // автозапуск звука запрещён без действия пользователя — включим по первому тапу
      console.info('музыка ждёт касания экрана', err?.name);
      musicOn = false;
    });
    const started = Date.now();
    clearInterval(musicTimer);
    musicTimer = setInterval(() => {
      const k = Math.min(1, (Date.now() - started) / musicFade);
      music.volume = musicVolume * k;
      if (k >= 1) clearInterval(musicTimer);
    }, 40);
  };

  /** Плавно убрать музыку и остановить. */
  const fadeOutMusic = () => {
    if (!music || !musicOn) return;
    clearInterval(musicTimer);
    const from = music.volume;
    const started = Date.now();
    musicTimer = setInterval(() => {
      const k = Math.min(1, (Date.now() - started) / (musicFade * 0.8));
      music.volume = from * (1 - k);
      if (k >= 1) {
        clearInterval(musicTimer);
        music.pause();
        musicOn = false;
      }
    }, 40);
  };

  if (music) {
    music.loop = true;
    music.preload = 'auto';
    music.volume = 0;
    // перезапуск после сворачивания страницы
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) fadeOutMusic();
      else if (anchor.visible) fadeInMusic();
    });
  }

  // Пробная версия: если браузер блокирует автозвук, не проигрываем
  // начало ролика без диктора. Кнопка вызывает play прямо из касания.
  const playPreview = async () => {
    if (!anchor.visible || isPinned) return;
    const attempt = ++playAttempt;
    video.muted = !config.audio;
    try {
      await video.play();
      if (attempt !== playAttempt || !anchor.visible || isPinned) {
        if (!anchor.visible || isPinned) video.pause();
        return;
      }
      playing = true;
      const btn = $('#ar-unmute');
      if (btn) btn.hidden = true;
      fadeInMusic();
    } catch (err) {
      if (attempt !== playAttempt || !anchor.visible || isPinned) return;
      playing = false;
      video.pause();
      const btn = $('#ar-unmute');
      if (btn) btn.hidden = false;
      fadeOutMusic();
      console.info('Для запуска видео требуется касание или повторная попытка', err?.name);
    }
  };

  const play = async () => {
    try {
      await video.play();
      playing = true;
      const btn = $('#ar-unmute');
      if (btn) btn.hidden = !config.audio;
    } catch (err) {
      if (video.muted) {
        console.info('видео не запустилось', err?.name);
        return;
      }
      // автозапуск со звуком запрещён браузером — стартуем беззвучно, звук по кнопке
      video.muted = true;
      try {
        await video.play();
        playing = true;
        const btn = $('#ar-unmute');
        if (btn) btn.hidden = false;
      } catch (e) {
        console.info('видео не запустилось даже без звука', e?.name);
      }
    }
  };

  // Видео показываем только когда готов первый кадр: до этого текстура пустая,
  // и вместо картинки видна серая/зеленоватая плашка.
  let firstFrame = false;
  const revealWhenReady = () => {
    if (firstFrame) {
      mesh.visible = true;
      return;
    }
    mesh.visible = false;
    const done = () => {
      firstFrame = true;
      mesh.visible = anchor.visible;
      layout();
    };
    // первый реально декодированный кадр — самый надёжный момент
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(done);
    else video.addEventListener('loadeddata', done, { once: true });
  };
  video.addEventListener('playing', () => revealWhenReady(), { once: true });

  anchor.onTargetFound = () => {
    setStatus(true);
    showPinButton(true);
    if (!stabilizer) fadeInMusic();
    revealWhenReady();
    if (stabilizer) playPreview();
    else if (!playing) play();
    else video.play().catch(() => {});
  };

  anchor.onTargetLost = () => {
    if (stabilizer) {
      playAttempt++;
      const btn = $('#ar-unmute');
      if (btn) btn.hidden = true;
    }
    stabilizer?.reset();
    setStatus(false);
    showPinButton(false);
    fadeOutMusic();
    mesh.visible = false;
    video.pause();
  };

  try {
    await mindarThree.start();
  } catch (err) {
    console.error('Не удалось запустить AR', err);
    showMessage(`<h2>Камера не запустилась</h2>${cameraReason(err)}${fallbackCard('')}`);
    return;
  }

  $('#ar-loading')?.classList.add('hidden');
  const hint = $('#ar-hint');
  if (hint) hint.hidden = false;

  // Вторая ступень сглаживания: экспоненциально догоняем позу, которую выдал трекер.
  // Убирает остаточное дрожание, не даёт эффекта «резинки».
  // 0 — выключено (максимально отзывчиво), 1 — почти статика. 0.22 ≈ приятная плавность.
  const smoothing = config.smoothing !== false && config.smoothing !== 0 ? clamp(Number(config.smoothing ?? 0.22), 0, 0.95) : 0;
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const targetPos = new THREE.Vector3();
  const targetQuat = new THREE.Quaternion();
  const targetScl = new THREE.Vector3(1, 1, 1);
  let smoothReady = false;

  function stepSmoothing(timeMs) {
    if (stabilizer) {
      stabilizer.step(timeMs);
      return;
    }
    if (!smoothing) return;
    const group = anchor.group;
    if (!group.visible) {
      smoothReady = false;
      return;
    }
    group.matrix.decompose(targetPos, targetQuat, targetScl);
    if (!smoothReady) {
      pos.copy(targetPos);
      quat.copy(targetQuat);
      scl.copy(targetScl);
      smoothReady = true;
    } else {
      pos.lerp(targetPos, 1 - smoothing);
      quat.slerp(targetQuat, 1 - smoothing);
      scl.lerp(targetScl, 1 - smoothing);
    }
    group.matrix.compose(pos, quat, scl);
  }

  renderer.setAnimationLoop((timeMs) => {
    stepSmoothing(timeMs);
    renderer.render(scene, camera);
  });

  const help = $('#ar-help');
  $('#ar-help-btn')?.addEventListener('click', (ev) => {
    ev.preventDefault();
    help?.classList.add('show');
    video.pause();
  });
  $('#ar-help-close')?.addEventListener('click', () => {
    help?.classList.remove('show');
    if (anchor.visible) {
      if (stabilizer) playPreview();
      else video.play().catch(() => {});
    }
  });
  help?.addEventListener('click', (ev) => {
    if (ev.target === help) {
      help.classList.remove('show');
      if (anchor.visible) {
        if (stabilizer) playPreview();
        else video.play().catch(() => {});
      }
    }
  });

  // ── Закрепить: видео на весь экран, камеру можно опустить ──────────────
  // Камера и трекинг останавливаются совсем — телефон не греется и не тратит батарею.
  const pinned = $('#ar-pinned');
  const pinnedVideo = $('#ar-pinned-video');
  const pinBtn = $('#ar-pin');
  let pinTime = 0;

  const showPinButton = (on) => {
    if (pinBtn && !isPinned) pinBtn.hidden = !on;
  };

  const pin = async () => {
    if (isPinned) return;
    isPinned = true;
    pinTime = video.currentTime || 0;
    if (stabilizer) {
      playAttempt++;
      stabilizer.reset();
      anchor.visible = false;
      anchor.group.visible = false;
      const btn = $('#ar-unmute');
      if (btn) btn.hidden = true;
    }

    // останавливаем камеру и трекинг
    try {
      mindarThree.stop();
    } catch (err) {
      console.warn('не удалось остановить камеру', err);
    }
    renderer.setAnimationLoop(null);
    video.pause();

    pinnedVideo.src = video.src;
    pinnedVideo.currentTime = pinTime;
    pinnedVideo.muted = video.muted;
    pinnedVideo.loop = video.loop;
    pinned.hidden = false;
    document.body.classList.add('ar-is-pinned');
    try {
      await pinnedVideo.play();
    } catch (err) {
      console.info('закреплённое видео не стартовало', err?.name);
    }
    // если звук был выключен — показать кнопку включения
    const soundBtn = $('#ar-pinned-sound');
    if (soundBtn) soundBtn.hidden = stabilizer ? !pinnedVideo.muted && !pinnedVideo.paused : !video.muted;
  };

  const unpin = async () => {
    if (!isPinned) return;
    isPinned = false;
    pinTime = pinnedVideo.currentTime || 0;
    pinnedVideo.pause();
    pinnedVideo.removeAttribute('src');
    pinnedVideo.load();
    pinned.hidden = true;
    document.body.classList.remove('ar-is-pinned');

    // возвращаем камеру и трекинг
    stabilizer?.reset();
    try {
      await mindarThree.start();
    } catch (err) {
      console.error('камера не запустилась заново', err);
      showMessage(`<h2>Камера не запустилась</h2>${cameraReason(err)}${fallbackCard('')}`);
      return;
    }
    renderer.setAnimationLoop((timeMs) => {
      stepSmoothing(timeMs);
      renderer.render(scene, camera);
    });
    // продолжаем с того же места и снова прячем до готового кадра
    video.currentTime = pinTime;
    firstFrame = false;
    mesh.visible = false;
    const resume = () => {
      firstFrame = true;
      mesh.visible = anchor.visible;
      layout();
    };
    if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(resume);
    else video.addEventListener('loadeddata', resume, { once: true });
    if (!stabilizer) video.play().catch(() => {});
    else if (anchor.visible && anchor.group.visible) playPreview();
    if (!anchor.visible) fadeOutMusic();
  };

  pinBtn?.addEventListener('click', pin);
  $('#ar-pinned-close')?.addEventListener('click', unpin);
  $('#ar-pinned-back')?.addEventListener('click', unpin);
  $('#ar-pinned-sound')?.addEventListener('click', async () => {
    pinnedVideo.muted = false;
    video.muted = false;
    try {
      await pinnedVideo.play();
      const soundBtn = $('#ar-pinned-sound');
      if (soundBtn) soundBtn.hidden = true;
    } catch (err) {
      console.warn(err);
    }
  });

  const unmuteBtn = $('#ar-unmute');
  unmuteBtn?.addEventListener('click', async () => {
    if (stabilizer) {
      // Оба вызова начинаются синхронно внутри касания, не после await.
      if (anchor.visible && !isPinned) fadeInMusic();
      await playPreview();
      return;
    }
    video.muted = false;
    try {
      await video.play();
      unmuteBtn.hidden = true;
    } catch (err) {
      console.warn('звук не включился', err);
    }
  });

  // тап по экрану — пауза/воспроизведение
  $('#ar-container')?.addEventListener('click', (ev) => {
    if (ev.target.closest('button, a')) return;
    if (stabilizer) {
      if (!anchor.visible || isPinned) return;
      if (video.paused) {
        fadeInMusic();
        playPreview();
      } else video.pause();
      return;
    }
    // браузеры не дают запустить звук до касания — первый тап включает музыку
    if (music && !musicOn && anchor.visible) fadeInMusic();
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) video.pause();
  });
}

function stopAll() {
  try {
    window.__ar?.stop?.();
  } catch (err) {
    console.warn(err);
  }
  document.querySelectorAll('#ar-container video, body > video').forEach((v) => {
    v.srcObject?.getTracks?.().forEach((t) => t.stop());
    v.pause();
  });
}

window.addEventListener('pagehide', stopAll);

start().catch((err) => {
  console.error('AR упал', err);
  showMessage(`<h2>Что-то пошло не так</h2>${fallbackCard(String(err?.message || err))}`);
});
