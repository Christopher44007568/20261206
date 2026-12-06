import { codePointLength, firstInvalidCodePoint } from './position.js';

// 校验一个字段。返回 null 表示通过，否则返回带码点偏移的错误。
// 约定：组合（composing）期间调用方不得触发本函数，因此这里只
// 处理已提交文本。
export function validateField(value, rule) {
  const text = String(value ?? '');
  const len = codePointLength(text);

  if (len === 0) {
    if (rule.required) {
      return {
        fieldId: rule.fieldId,
        code: 'REQUIRED',
        message: `${rule.label || rule.fieldId}为必填项`,
        index: 0,
        length: 0,
      };
    }
    return null;
  }

  if (rule.minRunes && len < rule.minRunes) {
    return {
      fieldId: rule.fieldId,
      code: 'TOO_SHORT',
      message: `至少需要 ${rule.minRunes} 个字符，当前 ${len} 个`,
      index: 0,
      length: len,
    };
  }

  if (rule.maxRunes && len > rule.maxRunes) {
    return {
      fieldId: rule.fieldId,
      code: 'TOO_LONG',
      message: `最多允许 ${rule.maxRunes} 个字符，当前 ${len} 个`,
      index: rule.maxRunes,
      length: len - rule.maxRunes,
    };
  }

  if (rule.pattern) {
    // 规则里的 pattern 描述“合法字符集合”，按单字符校验，
    // 忽略服务端样例附带的 * 等量词，避免空匹配放过非法字符。
    const charClass = rule.pattern.replace(/[*+?{][^}\]]*}?$/, '');
    const pattern = new RegExp(`^(?:${charClass})$`, 'u');
    const bad = firstInvalidCodePoint(text, pattern);
    if (bad >= 0) {
      return {
        fieldId: rule.fieldId,
        code: 'PATTERN',
        message: rule.patternHint || '包含不允许的字符',
        index: bad,
        length: 1,
      };
    }
  }

  return null;
}

// 对整组字段做校验，返回 fieldId -> 错误 的映射（无错误字段不在表中）。
export function validateForm(values, rules) {
  const errors = {};
  for (const rule of rules) {
    const err = validateField(values[rule.fieldId], rule);
    if (err) errors[rule.fieldId] = err;
  }
  return errors;
}
