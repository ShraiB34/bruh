// Компиляция AR-метки прямо в браузере (без сервера).
// Тяжёлая часть (tfjs + mind-ar) собрана заранее в /vendor/mindar/compiler.js.
import { compileTarget } from '../vendor/mindar/compiler.js';

const $ = (sel) => document.querySelector(sel);

const state = { img: null, busy: false };

function updateButton() {
  $('#compile-btn').disabled = state.busy || !state.img || !$('#item-id').value.trim();
}

function setProgress(percent) {
  $('#compile-progress').style.width = `${Math.max(0, Math.min(100, percent))}%`;
}

function sanitizeId(value) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function loadFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'async';
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });
  state.img = img;
  const idInput = $('#item-id');
  if (!idInput.value) idInput.value = sanitizeId(file.name.replace(/\.[^.]+$/, ''));
  const zone = $('#dropzone');
  zone.querySelector('.dz-title').innerHTML = `<strong>${file.name}</strong>`;
  zone.querySelector('.dz-sub').textContent = `${img.width}×${img.height} · нажмите, чтобы выбрать другое фото`;
  updateButton();
}

async function compile() {
  const id = sanitizeId($('#item-id').value);
  if (!id) {
    alert('Укажите id карточки: латиница, цифры, дефис');
    return;
  }
  if (!state.img) return;

  state.busy = true;
  updateButton();
  setProgress(0);
  const list = $('#compile-result');
  list.innerHTML = `<div class="compile-row"><div class="name">Собираем ${id}.mind…</div><div class="state">0%</div></div>`;
  const stateEl = list.querySelector('.state');

  const started = performance.now();
  try {
    const buffer = await compileTarget(state.img, (percent) => {
      const p = Math.round(percent);
      setProgress(p);
      stateEl.textContent = `${p}%`;
    });
    const blob = new Blob([buffer], { type: 'application/octet-stream' });
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    setProgress(100);
    stateEl.className = 'state ok';
    stateEl.textContent = `готово · ${(buffer.length / 1024).toFixed(0)} КБ · ${seconds} с`;
    list.innerHTML += `<div class="compile-row">
      <div class="name mono">content/targets/${id}.mind</div>
      <button class="btn btn-accent" id="download-target" type="button">Скачать</button>
    </div>`;
    $('#download-target').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${id}.mind`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
  } catch (err) {
    console.error(err);
    stateEl.className = 'state err';
    stateEl.textContent = 'ошибка';
    list.innerHTML += `<div class="notice" style="margin-top:12px"><span>⚠️</span><span>${String(err.message || err)}</span></div>`;
  } finally {
    state.busy = false;
    updateButton();
  }
}

function init() {
  const input = $('#photo-input');
  const drop = $('#dropzone');

  input.addEventListener('change', () => loadFile(input.files?.[0]));

  ['dragenter', 'dragover'].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.add('drag');
    }),
  );
  ['dragleave', 'drop'].forEach((ev) =>
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.remove('drag');
    }),
  );
  drop.addEventListener('drop', (e) => loadFile(e.dataTransfer?.files?.[0]));

  $('#item-id').addEventListener('input', updateButton);
  $('#compile-btn').addEventListener('click', compile);
}

init();
