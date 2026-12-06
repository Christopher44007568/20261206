// 位置映射：所有对外偏移量均以 Unicode 码点（字符）为单位，
// 而不是 UTF-16 code unit，避免 emoji、扩展 CJK 等代理对字符
// 在粘贴/撤销后被映射到半个字符。

export function codePointLength(text) {
  const s = String(text ?? '');
  let count = 0;
  for (const _ of s) count += 1;
  return count;
}

export function codePointSlice(text, start, end) {
  const s = String(text ?? '');
  return Array.from(s).slice(start, end).join('');
}

// UTF-16 偏移 -> 码点偏移。
export function codePointOffset(text, utf16Offset) {
  const s = String(text ?? '');
  const clamped = Math.max(0, Math.min(utf16Offset, s.length));
  let codeUnits = 0;
  let codePoints = 0;
  for (const ch of s) {
    if (codeUnits >= clamped) break;
    codeUnits += ch.length;
    codePoints += 1;
  }
  return codePoints;
}

// 码点偏移 -> UTF-16 偏移（供设置 selectionStart 等 DOM 属性）。
export function utf16Offset(text, codePointPos) {
  const s = String(text ?? '');
  let codePoints = 0;
  let codeUnits = 0;
  for (const ch of s) {
    if (codePoints >= codePointPos) break;
    codePoints += 1;
    codeUnits += ch.length;
  }
  return codeUnits;
}

// 校验结果里的码点偏移 -> 当前 DOM 选区可消费的 UTF-16 偏移。
export function mapToSelection(text, codePointPos) {
  return utf16Offset(text, codePointPos);
}

// 找出首个不满足正则的字符，返回其码点偏移；全部满足返回 -1。
export function firstInvalidCodePoint(text, pattern) {
  const chars = Array.from(String(text ?? ''));
  for (let i = 0; i < chars.length; i += 1) {
    if (!pattern.test(chars[i])) return i;
  }
  return -1;
}
