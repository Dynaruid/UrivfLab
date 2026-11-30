// SPDX-License-Identifier: BSD-3-Clause
// The package's ESM entry has the same exports as its published types.
declare module 'wgsl_reflect/wgsl_reflect.module.js' {
  export {
    ArrayInfo,
    StructInfo,
    WgslReflect,
    type TypeInfo,
    type VariableInfo,
  } from 'wgsl_reflect';
}
