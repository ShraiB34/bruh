// Мини-распаковщик ZIP без внешних зависимостей (deflate/store, UTF-8 и cp866/cp437 в именах).
import zlib from 'node:zlib';

export function decodeName(bytes, utf8Flag) {
  if (utf8Flag) return Buffer.from(bytes).toString('utf8');
  const buf = Buffer.from(bytes);
  // В архивах из Windows/старых программ имена часто в cp866 (русский) или cp437.
  const cp866 = new TextDecoder('ibm866').decode(buf);
  if (/[а-яА-ЯёЁ]/.test(cp866)) return cp866;
  let cp437 = '';
  try {
    cp437 = new TextDecoder('ibm437').decode(buf);
  } catch {
    cp437 = buf.toString('latin1');
  }
  if (/[а-яА-ЯёЁ]/.test(cp437)) return cp437;
  return buf.toString('utf8');
}

/** Читает центральный каталог и возвращает записи: {name, dir, method, compressedSize, size, offset}. */
export function readCentralDirectory(buffer) {
  const EOCD = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 70000; i--) {
    if (buffer.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd === -1) throw new Error('это не ZIP-архив (не найден конец каталога)');

  const count = buffer.readUInt16LE(eocd + 10);
  let cdOffset = buffer.readUInt32LE(eocd + 16);

  // Многотомный архив (zip -s) после склейки хранит относительное смещение каталога
  // (от начала тома). Сдвигаем на начало каталога, найденное по сигнатуре.
  const cdSig = Buffer.alloc(4);
  cdSig.writeUInt32LE(0x02014b50);
  if (cdOffset >= buffer.length || buffer.readUInt32LE(cdOffset) !== 0x02014b50) {
    let found = -1;
    for (let i = eocd - 4; i >= 0; i--) {
      if (buffer.readUInt32LE(i) === 0x02014b50) {
        found = i;
        break;
      }
    }
    if (found !== -1) {
      // найдено начало каталога; уточняем по количеству записей, чтобы попасть в первую
      let start = found;
      for (let k = 1; k < count; k++) {
        const prev = buffer.lastIndexOf(cdSig, start - 1);
        if (prev === -1) break;
        start = prev;
      }
      cdOffset = start;
    }
  }

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const size = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const localOffset = buffer.readUInt32LE(p + 42);
    const name = decodeName(buffer.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    entries.push({
      name: name.replace(/\\/g, '/'),
      dir: name.endsWith('/'),
      method,
      compressedSize,
      size,
      offset: localOffset,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Возвращает распакованное содержимое записи. */
export function readEntry(buffer, entry) {
  const p = entry.offset;
  if (buffer.readUInt32LE(p) !== 0x04034b50) throw new Error(`битый заголовок файла: ${entry.name}`);
  const nameLen = buffer.readUInt16LE(p + 26);
  const extraLen = buffer.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const raw = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return zlib.inflateRawSync(raw);
  throw new Error(`неподдерживаемый метод сжатия ${entry.method} у ${entry.name}`);
}

/** Безопасное имя пути (защита от ../ и абсолютных путей). */
export function safeRelativePath(name) {
  return name
    .split('/')
    .filter((part) => part && part !== '.' && part !== '..')
    .join('/');
}

/**
 * Если смещения в каталоге испорчены (битый/недокачанный архив), расставляем их
 * по порядку реальных локальных заголовков. Порядок записей в каталоге совпадает
 * с порядком файлов в архиве, поэтому это обычно восстанавливает чтение.
 * @returns {boolean} удалось ли починить
 */
export function repairOffsets(buffer, entries) {
  const sig = Buffer.alloc(4);
  sig.writeUInt32LE(0x04034b50);
  const positions = [];
  let i = -1;
  while ((i = buffer.indexOf(sig, i + 1)) !== -1) {
    positions.push(i);
    if (positions.length > 200000) break;
  }
  if (positions.length < entries.length) return false;
  // сопоставляем с конца: последний локальный заголовок = последняя запись
  const useful = positions.slice(positions.length - entries.length);
  const offsetShift = positions[0] === 0 ? 0 : 0; // выравнивания нет, просто позиции
  entries.forEach((entry, idx) => {
    const candidate = useful[idx];
    if (candidate === undefined) return;
    if (buffer.readUInt32LE(candidate) === 0x04034b50) entry.offset = candidate + offsetShift;
  });
  return entries.every((e) => e.dir || buffer.readUInt32LE(e.offset) === 0x04034b50);
}
