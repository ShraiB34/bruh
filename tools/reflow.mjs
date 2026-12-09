#!/usr/bin/env node
// reflow.mjs — пересборка ролика «экран подстраивается под речь».
//
// Прежний подход втискивал озвучку в готовые окна слайдов: речь ускорялась
// и замедлялась, текст сокращался, слоги подрезались — и всё равно
// расходилось. Подход неверный.
//
// Здесь наоборот. Для каждой фразы известен участок исходного видео
// [start, end], где её текст ПОЛНОСТЬЮ допечатан. Слайд проигрывает этот
// участок (видно, как текст печатается), а если фраза звучит дольше —
// последний кадр замирает на нужное время. Текст всегда успевает
// дописаться, речь всегда звучит целиком и в своём темпе.
//
// Использование: node tools/reflow.mjs <id> [--dry]
//
// flow.json:
// {
//   "source": "media/video/morse-source.mp4",
//   "fps": 60,
//   "cues": [
//     { "start": 0,    "end": 6.6,  "audio": [] },
//     { "start": 6.6,  "end": 8.0,  "audio": ["f01.mp3"] },
//     { "start": 8.0,  "end": 11.3, "audio": ["f02.mp3"] }
//   ]
// }

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ffmpeg = process.env.FFMPEG || '/home/user/bruh/node_modules/@ffmpeg-installer/linux-x64/ffmpeg';
const id = process.argv[2];
const dry = process.argv.includes('--dry');
if (!id) {
  console.error('Использование: node tools/reflow.mjs <id> [--dry]');
  process.exit(1);
}

const dir = path.join('media', 'voice', id);
const flowPath = path.join(dir, 'flow.json');
if (!fs.existsSync(flowPath)) {
  console.error(`Нет ${flowPath}`);
  process.exit(1);
}
const flow = JSON.parse(fs.readFileSync(flowPath, 'utf8'));
const source = flow.source || path.join('media', 'video', `${id}.mp4`);
const PAD = flow.pad ?? 0.5; // воздух после последнего слова
const GAP = flow.gap ?? 0.25; // пауза между фразами внутри слайда
const MIN = flow.min ?? 1.0;
const FPS = flow.fps ?? 60;

function probe(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const m = (r.stderr || '').match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

// Границы речи внутри файла: тишину в начале и в конце не произносим.
function bounds(file, dur) {
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.06', '-f', 'null', '/dev/null'],
    { encoding: 'utf8' },
  );
  const err = r.stderr || '';
  const beginsAtZero = /silence_start: 0(\.0+)?\s/.test(err);
  const head = beginsAtZero ? Number(((err.match(/silence_end: ([0-9.]+)/) || [])[1] ?? 0)) : 0;
  const ends = [...err.matchAll(/silence_end: ([0-9.]+)/g)].map((m) => Number(m[1]));
  const lastEnd = ends.length ? ends[ends.length - 1] : dur;
  const tail = Math.max(0, dur - lastEnd);
  return { head: Math.min(head, dur * 0.5), tail: Math.min(tail, dur * 0.5) };
}

const SR = 44100;

// ── титры ────────────────────────────────────────────────────────────────
// В исходнике текст печатается по буквам и обрывается краем экрана, не
// успевая дописаться. Поэтому родной текст накрываем плашкой и пишем свой,
// полный — он виден целиком и совпадает со словами диктора.
function ts(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}`;
}
const BAND_TOP = flow.bandTop ?? 540;
const BAND_H = flow.bandHeight ?? 300;
const SUBS = flow.subtitles !== false;
const bandLines = [];
const subLines = [];

const segs = flow.cues.map((cue, i) => {
  const parts = (cue.audio || []).map((name) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      console.error(`Нет файла фразы: ${name}`);
      process.exit(1);
    }
    const d = probe(file);
    const b = bounds(file, d);
    const speech = Math.max(0.2, d - b.head - b.tail);
    // выравнивание по средней громкости САМОЙ РЕЧИ (не по пику)
    const lv = spawnSync(
      ffmpeg,
      ['-hide_banner', '-ss', String(b.head), '-t', String(speech), '-i', file,
        '-af', 'volumedetect', '-f', 'null', '/dev/null'],
      { encoding: 'utf8' },
    );
    const mean = Number((((lv.stderr || '').match(/mean_volume: (-?[0-9.]+)/) || [])[1]) ?? -19);
    const lv2 = spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '/dev/null'],
      { encoding: 'utf8' });
    const peak = Number((((lv2.stderr || '').match(/max_volume: (-?[0-9.]+)/) || [])[1]) ?? -1);
    let gain = Math.min(20, Math.max(-12, -19 - mean));
    gain = Math.min(gain, -0.5 - peak);
    return { name, file, head: b.head, speech, gain: Math.round(gain * 10) / 10 };
  });

  const audioLen = parts.reduce((s, p) => s + p.speech + GAP, 0);
  const srcLen = cue.end - cue.start;
  // слайд живёт ровно столько, сколько звучит фраза
  const dur = parts.length ? Math.max(MIN, audioLen + PAD - GAP) : srcLen;
  // видео внутри слайда растягиваем/сжимаем до этой длительности
  const k = dur / srcLen;
  return { i, ...cue, parts, srcLen, dur, k };
});

// время накопления для титров
let acc = 0;
segs.forEach((s) => {
  const txt = (s.text || '').replace(/\n/g, '\\N');
  if (SUBS && s.audio.length) {
    // плашка живёт весь блок — она закрывает родной обрезанный текст
    bandLines.push(
      `Dialogue: 1,${ts(acc)},${ts(acc + s.dur)},Band,,0,0,0,,` +
        `{\\p1\\pos(0,${BAND_TOP})\\c&H00F3F5F0&\\alpha&H0&}` +
        `m 0 0 l 720 0 720 ${BAND_H} 0 ${BAND_H}{\\p0}`,
    );
    const speech = s.parts.reduce((a, p) => a + p.speech + GAP, 0) - GAP;
    if (txt) {
      subLines.push(
        `Dialogue: 2,${ts(acc + 0.04)},${ts(acc + speech + 0.30)},Sub,,0,0,0,,` +
          `{\\pos(360,${BAND_TOP + BAND_H / 2})}${txt}`,
      );
    }
  }
  acc += s.dur;
});

const totalIn = segs.reduce((s, x) => s + x.srcLen, 0);
const totalOut = segs.reduce((s, x) => s + x.dur, 0);

console.log('  слайд | исходник | станет | видео | речь');
let prevEnd = 0;
segs.forEach((s) => {
  const sp = s.parts.reduce((a, p) => a + p.speech, 0);
  const note = s.k > 1.05 ? ` заморозка ${(s.dur - s.srcLen).toFixed(1)}с` : s.k < 0.95 ? ' быстрее' : '';
  console.log(
    `  ${String(s.i + 1).padStart(5)} | ${s.srcLen.toFixed(2).padStart(7)}с | ` +
      `${s.dur.toFixed(2).padStart(5)}с | ×${s.k.toFixed(2)}${note.padEnd(18)} | ${sp.toFixed(2)}с`,
  );
  if (s.start < prevEnd - 0.01) console.log(`   ⚠ слайд ${s.i + 1}: перекрытие с предыдущим`);
  prevEnd = s.end;
});
console.log(`  ИТОГО: ${totalIn.toFixed(1)}с → ${totalOut.toFixed(1)}с`);
if (dry) process.exit(0);

// ── сборка ────────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync('/tmp/reflow-');
const list = [];

segs.forEach((s, i) => {
  const out = path.join(tmp, `seg${String(i).padStart(3, '0')}.mp4`);
  // Видео: вырезаем участок, растягиваем/сжимаем под длительность фразы.
  // setpts меняет скорость; tpad=clone замирает на последнем кадре, если
  // фраза длиннее участка — так текст всегда успевает допечататься.
  const vf =
    `trim=start=${s.start}:end=${s.end},setpts=PTS-STARTPTS,` +
    `setpts=PTS*${s.k.toFixed(6)},` +
    `tpad=stop_mode=clone:stop_duration=${(2.0).toFixed(3)},` +
    `trim=0:${s.dur.toFixed(3)},fps=${FPS}`;

  const args = ['-y', '-loglevel', 'error', '-i', source];
  const pre = [];
  s.parts.forEach((p, j) => {
    args.push('-i', p.file);
    pre.push(
      `[${j + 1}:a]volume=${p.gain.toFixed(2)}dB,` +
        `atrim=start=${p.head.toFixed(3)},asetpts=N/${SR}/TB,` +
        `aformat=sample_fmts=fltp:sample_rates=${SR}:channel_layouts=mono[a${j}]`,
    );
  });

  const n = s.parts.length;
  let afilter;
  if (n === 0) {
    afilter = `anullsrc=r=${SR}:cl=mono,atrim=0:${s.dur.toFixed(3)}[aout]`;
  } else if (n === 1) {
    afilter =
      pre.join(';') +
      `;[a0]apad=pad_len=${Math.ceil((s.dur + 1) * SR)},atrim=0:${s.dur.toFixed(3)},` +
      `afade=t=out:st=${Math.max(0, s.dur - 0.03).toFixed(3)}:d=0.03[aout]`;
  } else {
    const withGaps = s.parts.map(
      (p, j) =>
        `[a${j}]apad=pad_len=${Math.ceil((p.speech + GAP) * SR)},` +
        `atrim=0:${(p.speech + GAP).toFixed(3)}[g${j}]`,
    );
    afilter =
      pre.join(';') + ';' + withGaps.join(';') + ';' +
      `${s.parts.map((_, j) => `[g${j}]`).join('')}concat=n=${n}:v=0:a=1[cat];` +
      `[cat]apad=pad_len=${Math.ceil((s.dur + 1) * SR)},atrim=0:${s.dur.toFixed(3)},` +
      `afade=t=out:st=${Math.max(0, s.dur - 0.03).toFixed(3)}:d=0.03[aout]`;
  }

  args.push(
    '-filter_complex', `[0:v]${vf}[vout];${afilter}`,
    '-map', '[vout]', '-map', '[aout]',
    '-t', s.dur.toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-ar', String(SR), '-ac', '1',
    out,
  );
  execFileSync(ffmpeg, args, { stdio: 'pipe' });
  list.push(`file '${out}'`);
  process.stdout.write(`\r  собрано слайдов: ${i + 1}/${segs.length}   `);
});
console.log('');

const listFile = path.join(tmp, 'list.txt');
fs.writeFileSync(listFile, list.join('\n') + '\n');
const final = path.join('media', 'video', `${id}-reflow.mp4`);
execFileSync(
  ffmpeg,
  ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy', '-movflags', '+faststart', final],
  { stdio: 'pipe' },
);
// титры накладываем на ГОТОВОЕ видео: тайминги ASS считаются по финалу,
// иначе они съезжают вместе с растянутыми блоками
if (SUBS && subLines.length) {
  const assPath = path.join(tmp, 'subs.ass');
  fs.writeFileSync(
    assPath,
    `[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,DejaVu Sans,${flow.subSize ?? 42},&H00B03A1B,&H00B03A1B,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,5,36,36,0,204
Style: Band,DejaVu Sans,10,&H00000000,&H00000000,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,204

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${bandLines.concat(subLines).join('\n')}
`,
  );
  const withSubs = path.join('media', 'video', `${id}-subs.mp4`);
  execFileSync(
    ffmpeg,
    ['-y', '-loglevel', 'error', '-i', final,
      '-vf', `subtitles=filename=${assPath}`,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
      '-c:a', 'copy', '-movflags', '+faststart', withSubs],
    { stdio: 'pipe' },
  );
  fs.unlinkSync(final);
  fs.renameSync(withSubs, final);
}

console.log(`  ✅ ${final} — ${probe(final).toFixed(1)} с, ${(fs.statSync(final).size / 1048576).toFixed(1)} МБ`);
