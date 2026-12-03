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

function validate(type, value, label, schema) {
  if (Array.isArray(type)) {
    const [container, inner] = type;
    if (container === 'Option') {
      if (value !== null) validate(inner, value, label, schema);
      return;
    }
    if (!Array.isArray(value)) throw new TypeError(label + ' requires an array');
    for (const [i, item] of value.entries()) validate(inner, item, label + '[' + i + ']', schema);
    return;
  }
  if (typeof type === 'object') {
    const definition = schema?.[type.ref];
    if (!definition) throw new TypeError(label + ' has unknown type ' + type.ref);
    if (definition.values) {
      if (!definition.values.includes(value)) throw new TypeError(label + ' requires ' + type.ref);
      return;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new TypeError(label + ' requires ' + type.ref);
    for (const [field, fieldType] of definition.fields) {
      if (!Object.hasOwn(value, field)) throw new TypeError(label + ' requires field ' + field);
      validate(fieldType, value[field], label + '.' + field, schema);
    }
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

export async function checkedBinding(name, inputType, outputType, value, call, schema) {
  validate(inputType, value, name + ' input', schema);
  const result = await call(value);
  validate(outputType, result, name + ' result', schema);
  return result;
}

export function invokeBinding(
  name,
  inputType,
  outputType,
  value,
  invoke = invokeAppBackend,
  schema,
) {
  return checkedBinding(name, inputType, outputType, value, (input) => invoke(name, input), schema);
}
