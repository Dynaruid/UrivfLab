// SPDX-License-Identifier: BSD-3-Clause
import { invokeAppBackend } from '@urivf/sdk/frontend/dom/environment';

const integers = {
  i8: [-128, 127],
  u8: [0, 255],
  i16: [-32768, 32767],
  u16: [0, 65535],
  i32: [-2147483648, 2147483647],
  u32: [0, 4294967295],
  i64: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  u64: [0, Number.MAX_SAFE_INTEGER],
};

function validate(type, value, label) {
  if (Array.isArray(type)) {
    const [container, inner] = type;
    if (container === 'Option') {
      if (value !== null) validate(inner, value, label);
      return;
    }
    if (!Array.isArray(value)) throw new TypeError(label + ' requires an array');
    for (const item of value) validate(inner, item, label);
    return;
  }
  const range = integers[type];
  if (range) {
    if (!Number.isSafeInteger(value) || value < range[0] || value > range[1])
      throw new RangeError(label + ' requires a bounded ' + type);
    return;
  }
  if (
    (type === 'String' && typeof value === 'string') ||
    (type === 'bool' && typeof value === 'boolean') ||
    (type === 'f64' && Number.isFinite(value)) ||
    (type === '()' && value === null)
  )
    return;
  throw new TypeError(label + ' requires ' + type);
}

export async function invokeBinding(name, inputType, outputType, value, invoke = invokeAppBackend) {
  validate(inputType, value, name + ' input');
  const result = await invoke(name, value);
  validate(outputType, result, name + ' result');
  return result;
}
