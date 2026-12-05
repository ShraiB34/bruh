// Мини-парсер YAML (подмножество, достаточное для ar.config.yml / ar.content.yml).
// Поддерживает: комментарии (#), вложенные словари по отступам, списки "- ",
// строки в кавычках, числа, true/false/null, многострочный текст через |.

export function parseYaml(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const clean = [];
  for (const raw of lines) {
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const noComment = stripComment(raw);
    if (!noComment.trim()) continue;
    clean.push({ indent: noComment.match(/^ */)[0].length, text: noComment.trim(), raw: noComment });
  }
  let i = 0;

  function parseBlock(indent) {
    if (i >= clean.length) return null;
    if (clean[i].indent < indent) return null;
    if (clean[i].text.startsWith('- ') || clean[i].text === '-') return parseList(clean[i].indent);
    return parseMap(clean[i].indent);
  }

  function parseMap(indent) {
    const out = {};
    while (i < clean.length && clean[i].indent === indent && !clean[i].text.startsWith('- ')) {
      const line = clean[i];
      const m = line.text.match(/^([^:]+):(.*)$/);
      if (!m) { i++; continue; }
      const key = m[1].trim().replace(/^["']|["']$/g, '');
      const rest = m[2].trim();
      i++;
      if (rest === '') {
        if (i < clean.length && clean[i].indent > indent) out[key] = parseBlock(clean[i].indent);
        else if (i < clean.length && clean[i].indent === indent && clean[i].text.startsWith('- ')) out[key] = parseList(indent);
        else out[key] = null;
      } else if (rest === '|' || rest === '>') {
        const parts = [];
        while (i < clean.length && clean[i].indent > indent) { parts.push(clean[i].raw.trim()); i++; }
        out[key] = parts.join(' ');
      } else {
        out[key] = scalar(rest);
      }
    }
    return out;
  }

  function parseList(indent) {
    const out = [];
    while (i < clean.length && clean[i].indent === indent && clean[i].text.startsWith('-')) {
      const line = clean[i];
      const rest = line.text.replace(/^-\s*/, '');
      if (rest === '') {
        i++;
        out.push(i < clean.length && clean[i].indent > indent ? parseBlock(clean[i].indent) : null);
      } else if (/^[^:]+:\s/.test(rest) || /^[^:]+:$/.test(rest)) {
        // элемент списка — словарь, начинающийся на этой же строке
        const itemIndent = indent + (line.text.length - rest.length);
        clean[i] = { indent: itemIndent, text: rest, raw: line.raw };
        out.push(parseMap(itemIndent));
      } else {
        out.push(scalar(rest));
        i++;
      }
    }
    return out;
  }

  return parseBlock(clean.length ? clean[0].indent : 0) || {};
}

function stripComment(line) {
  let out = '';
  let quote = null;
  for (let k = 0; k < line.length; k++) {
    const ch = line[k];
    if (quote) { out += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
    if (ch === '#' && (k === 0 || /\s/.test(line[k - 1]))) break;
    out += ch;
  }
  return out.replace(/\s+$/, '');
}

function scalar(v) {
  const s = v.trim();
  if (/^".*"$/.test(s) || /^'.*'$/.test(s)) return s.slice(1, -1);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^(null|~)$/i.test(s)) return null;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
  return s;
}
