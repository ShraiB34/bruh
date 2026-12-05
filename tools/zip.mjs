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
  const cdOffset = buffer.readUInt32LE(eocd + 16);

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
