#!/usr/bin/env node
// Импорт архива с AR-контентом (ZIP из Web-AR.Studio, «обычный» архив с фото/видео и т.п.).
//
//   npm run import            — берёт все *.zip из папки incoming/
//   npm run import -- path.zip
//
// Что делает:
//   1) распаковывает архив в incoming/<имя-архива>/
//   2) находит фото и видео
//   3) медиа раскладывает по media/photo, media/video, media/poster
//   4) пишет черновик ar.content.draft.yml — его нужно проверить и перенести в ar.content.yml
//   5) печатает отчёт, что нашлось и чего не хватает
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, ensureDir, exists, humanSize, itemUrl, readConfig } from './lib.mjs';
import { readCentralDirectory, readEntry, safeRelativePath, repairOffsets } from './zip.mjs';
import { imageSize, videoSize } from './media.mjs';

const INCOMING = path.join(ROOT, 'incoming');
const UNPACK = path.join(INCOMING, '_unpacked');

const PHOTO_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const SKIP_DIR = /(^|\/)(node_modules|__MACOSX|\.git)(\/|$)/;

function slugify(name, fallback) {
  const map = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  const latin = String(name)
    .toLowerCase()
    .split('')
    .map((ch) => (map[ch] !== undefined ? map[ch] : ch))
    .join('')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 48);
  return latin || fallback;
}

function listFiles(dir, base = '') {
  const out = [];
  if (!exists(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (SKIP_DIR.test(rel)) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(abs, rel));
    else out.push({ rel, abs, size: fs.statSync(abs).size });
  }
  return out;
}

/** Склеивает многотомный архив (archive.z01 + .z02 + … + .zip  или  file.zip.001 + .002 …). */
function mergeParts(parts, outPath) {
  const fd = fs.openSync(outPath, 'w');
  for (const part of parts) fs.writeSync(fd, fs.readFileSync(part));
  fs.closeSync(fd);
  return outPath;
}

function findSplitArchives(dir) {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const groups = new Map();

  // вариант 1: archive.z01, archive.z02, …, archive.zip  (zip -s)
  for (const f of files) {
    const m = f.match(/^(.*)\.(z\d{2})$/i);
    if (!m) continue;
    const base = m[1];
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push({ file: f, idx: parseInt(m[2].slice(1), 10) });
  }
  const result = [];
  for (const [base, list] of groups) {
    const last = `${base}.zip`;
    if (!files.includes(last)) continue;
    list.sort((a, b) => a.idx - b.idx);
    result.push({ name: base, parts: [...list.map((x) => path.join(dir, x.file)), path.join(dir, last)] });
  }

  // вариант 2: file.zip.001, file.zip.002, …  (разбиение на куски)
  const chunks = new Map();
  for (const f of files) {
    const m = f.match(/^(.*)\.zip\.(\d{3})$/i);
    if (!m) continue;
    const base = m[1];
    if (!chunks.has(base)) chunks.set(base, []);
    chunks.get(base).push({ file: f, idx: parseInt(m[2], 10) });
  }
  for (const [base, list] of chunks) {
    list.sort((a, b) => a.idx - b.idx);
    result.push({ name: base, parts: list.map((x) => path.join(dir, x.file)) });
  }
  return result;
}

function unpackArchive(zipPath, outDir) {
  const buffer = fs.readFileSync(zipPath);
  const entries = readCentralDirectory(buffer);
  // смещения могут «съехать» у многотомных/склеенных архивов — пробуем починить
  const offsetsOk = entries.every((e) => e.dir || buffer.readUInt32LE(e.offset) === 0x04034b50);
  if (!offsetsOk) repairOffsets(buffer, entries);
  let files = 0;
  let bytes = 0;
  const failed = [];
  for (const entry of entries) {
    if (entry.dir) continue;
    const rel = safeRelativePath(entry.name);
    if (!rel || SKIP_DIR.test(rel)) continue;
    const dest = path.join(outDir, rel);
    ensureDir(path.dirname(dest));
    try {
      const data = readEntry(buffer, entry);
      fs.writeFileSync(dest, data);
      files++;
      bytes += data.length;
    } catch (err) {
      failed.push(`${rel}: ${err.message}`);
    }
  }
  return { files, bytes, entries: entries.length, failed };
}

function copyWithUniqueName(src, destDir, baseName) {
  ensureDir(destDir);
  let name = baseName;
  let i = 2;
  while (exists(path.join(destDir, name)) && fs.statSync(path.join(destDir, name)).size !== fs.statSync(src).size) {
    name = baseName.replace(/(\.[^.]+)$/, `-${i}$1`);
    i++;
  }
  fs.copyFileSync(src, path.join(destDir, name));
  return name;
}

function main() {
  ensureDir(INCOMING);
  const arg = process.argv[2];
  const rootZips = fs
    .readdirSync(ROOT)
    .filter((f) => f.toLowerCase().endsWith('.zip'))
    .map((f) => path.join(ROOT, f));
  const incomingZips = fs
    .readdirSync(INCOMING)
    .filter((f) => f.toLowerCase().endsWith('.zip'))
    .map((f) => path.join(INCOMING, f));
  const splits = arg ? [] : [...findSplitArchives(ROOT), ...findSplitArchives(INCOMING)];
  const splitPartFiles = new Set(splits.flatMap((x) => x.parts.map((p) => path.resolve(p))));
  const zips = arg ? [path.resolve(arg)] : [...incomingZips, ...rootZips].filter((z) => !splitPartFiles.has(path.resolve(z)));

  if (!zips.length && !splits.length) {
    console.log(
      `\n📥 Положите архив в корень репозитория или в ${path.relative(ROOT, INCOMING)}/ и запустите: npm run import\n`,
    );
    return;
  }

  // многотомные архивы сначала склеиваем в один файл
  ensureDir(UNPACK);
  for (const split of splits) {
    const merged = path.join(UNPACK, `${slugify(split.name, 'archive')}.zip`);
    mergeParts(split.parts, merged);
    console.log(`\n🧩 Склеен многотомный архив ${split.name}: ${split.parts.length} частей → ${humanSize(fs.statSync(merged).size)}`);
    zips.push(merged);
  }

  const found = [];
  for (const zip of zips) {
    if (!exists(zip)) {
      console.error(`✖ нет файла ${zip}`);
      continue;
    }
    const base = slugify(path.basename(zip, path.extname(zip)), 'archive');
    const outDir = path.join(UNPACK, base);
    console.log(`\n📦 ${path.basename(zip)} (${humanSize(fs.statSync(zip).size)})`);
    try {
      const info = unpackArchive(zip, outDir);
      console.log(`   распаковано файлов: ${info.files} · ${humanSize(info.bytes)}`);
      if (info.failed.length) {
        console.log(`   ⚠ не удалось прочитать ${info.failed.length} файл(ов):`);
        info.failed.slice(0, 5).forEach((f) => console.log(`      · ${f}`));
        if (info.failed.length > 5) console.log(`      … и ещё ${info.failed.length - 5}`);
        console.log('      Обычно это признак недокачанного или битого архива — перекачайте и запустите снова.');
      }
    } catch (err) {
      console.error(`   ✖ ${err.message}`);
      continue;
    }
    found.push({ archive: base, dir: outDir });
  }

  if (!found.length) return;

  const photos = [];
  const videos = [];
  const posters = [];
  const others = [];

  for (const { archive, dir } of found) {
    for (const file of listFiles(dir)) {
      const ext = path.extname(file.rel).toLowerCase();
      const rec = { ...file, archive };
      if (/^incoming\//.test(file.rel)) continue;
      if (PHOTO_EXT.has(ext)) {
        const size = imageSize(file.abs);
        if (!size) {
          others.push(rec);
          continue;
        }
        rec.width = size.width;
        rec.height = size.height;
        if (/poster|preview|thumb|cover|превью/i.test(file.rel)) posters.push(rec);
        else photos.push(rec);
      } else if (VIDEO_EXT.has(ext)) {
        const size = videoSize(file.abs);
        rec.width = size?.width;
        rec.height = size?.height;
        videos.push(rec);
      } else others.push(rec);
    }
  }

  const natural = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
  const byName = (a, b) => natural.compare(path.basename(a.rel), path.basename(b.rel));
  photos.sort(byName);
  videos.sort(byName);

  console.log('\n🖼  Фото (кандидаты в AR-метки):');
  if (!photos.length) console.log('   — не найдено');
  photos.forEach((p, i) => console.log(`   ${i + 1}. ${p.rel} · ${p.width}×${p.height} · ${humanSize(p.size)}`));

  console.log('\n🎬 Видео:');
  if (!videos.length) console.log('   — не найдено');
  videos.forEach((v, i) => console.log(`   ${i + 1}. ${v.rel} · ${v.width ? `${v.width}×${v.height}` : 'размер ?'} · ${humanSize(v.size)}`));

  const videoBytes = videos.reduce((acc, v) => acc + v.size, 0);
  if (videos.length) {
    const PART_LIMIT = 25 * 1024 * 1024;
    console.log(`\n⚖️  Видео всего: ${humanSize(videoBytes)} (${videos.length} шт.)`);

    const oversized = videos.filter((v) => v.size > 100 * 1024 * 1024);
    if (oversized.length) {
      console.log('   ⚠ больше 100 МБ (GitHub такой файл не примет, нужно сжать):');
      oversized.forEach((v) => console.log(`      · ${v.rel} — ${humanSize(v.size)}`));
    }

    if (videoBytes > PART_LIMIT) {
      const parts = Math.ceil(videoBytes / PART_LIMIT);
      const perPart = Math.ceil(videos.length / parts);
      console.log(`   Чтобы загрузить это на GitHub, разбейте на ${parts} пачки по ~${perPart} ролика:`);
      let acc = 0;
      let n = 1;
      const bucket = [];
      for (const v of videos) {
        bucket.push(v.rel);
        acc += v.size;
        if (acc >= PART_LIMIT) {
          console.log(`   пачка ${n} (${humanSize(acc)}): ${bucket.join(', ')}`);
          n++;
          acc = 0;
          bucket.length = 0;
        }
      }
      if (bucket.length) console.log(`   пачка ${n} (${humanSize(acc)}): ${bucket.join(', ')}`);
    }
  }

  if (others.length) {
    console.log('\n📄 Прочие файлы (не медиа):');
    others.slice(0, 25).forEach((o) => console.log(`   · ${o.rel}`));
    if (others.length > 25) console.log(`   … и ещё ${others.length - 25}`);
  }

  // --- раскладка медиа и черновик конфига ---
  const draft = [];
  for (const [idx, photo] of photos.entries()) {
    const baseName = path.basename(photo.rel, path.extname(photo.rel));
    const idBase = slugify(/[a-zA-Zа-яА-Я]{2,}/.test(baseName) ? baseName : '', '') || `item-${idx + 1}`;
    const id = `${idBase}`.slice(0, 40);
    const photoName = copyWithUniqueName(photo.abs, path.join(ROOT, 'media/photo'), `${id}${path.extname(photo.rel).toLowerCase()}`);
    const video = videos[idx];
    let videoName = '';
    if (video) {
      videoName = copyWithUniqueName(video.abs, path.join(ROOT, 'media/video'), `${id}${path.extname(video.rel).toLowerCase()}`);
    }
    let posterName = '';
    const poster = posters[idx];
    if (poster) {
      posterName = copyWithUniqueName(poster.abs, path.join(ROOT, 'media/poster'), `${id}${path.extname(poster.rel).toLowerCase()}`);
    }
    draft.push({
      id,
      photoId: slugify(path.basename(photoName, path.extname(photoName)), ''),
      videoId: videoName ? slugify(path.basename(videoName, path.extname(videoName)), '') : '',
      photo: `media/photo/${photoName}`,
      video: videoName ? `media/video/${videoName}` : '',
      videoName,
      poster: posterName ? `media/poster/${posterName}` : '',
    });
  }

  const mismatched = draft.filter((d) => d.videoId && d.photoId !== d.videoId);
  if (mismatched.length) {
    console.log(`\n⚠ У ${mismatched.length} карточ(ек) имя фото и видео не совпадает — проверьте пары:`);
    mismatched.slice(0, 10).forEach((d) => console.log(`   · фото ${path.basename(d.photo)} ↔ видео ${d.videoName}`));
  }

  if (draft.length) {
    const lines = [
      '# ЧЕРНОВИК, создан npm run import — проверьте и перенесите в ar.content.yml',
      '# Пары «фото ↔ видео» собраны по убыванию размера: поправьте, если порядок не совпал.',
      '',
      'items:',
    ];
    for (const d of draft) {
      lines.push(`  - id: ${d.id}`);
      lines.push(`    title: "${d.id}"`);
      lines.push(`    caption: ""`);
      lines.push(`    photo: ${d.photo}`);
      if (d.video) lines.push(`    video: ${d.video}`);
      else lines.push('    # video: media/video/<файл>.mp4   # видео для этого фото не нашлось');
      if (d.poster) lines.push(`    poster: ${d.poster}`);
      lines.push('    audio: false');
      lines.push('    loop: false');
      lines.push('');
    }
    fs.writeFileSync(path.join(ROOT, 'ar.content.draft.yml'), lines.join('\n'));
    console.log(`\n📝 Черновик конфига: ar.content.draft.yml (${draft.length} карточек)`);
    if (videos.length && videos.length !== photos.length) {
      console.log(`   ⚠ фото ${photos.length}, видео ${videos.length} — сопоставьте вручную в ar.content.yml`);
    }
  } else {
    console.log('\n⚠ Фото не найдены — нечего импортировать.');
  }

  console.log(`\n📂 Распакованные архивы: ${path.relative(ROOT, UNPACK)}/ (в git не попадают)`);
  console.log('   Дальше: поправьте ar.content.draft.yml → скопируйте в ar.content.yml → npm run build\n');
}

main();
