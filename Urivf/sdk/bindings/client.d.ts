// SPDX-License-Identifier: BSD-3-Clause
export type BackendInvoke = (name: string, input: unknown) => Promise<unknown>;
type WireType =
  | 'String'
  | 'bool'
  | 'f64'
  | '()'
  | 'i8'
  | 'u8'
  | 'i16'
  | 'u16'
  | 'i32'
  | 'u32'
  | 'i64'
  | 'u64'
  | { readonly ref: string }
  | readonly ['Vec' | 'Option', WireType];
type Schema = Readonly<
  Record<
    string,
    | { readonly values: readonly string[] }
    | { readonly fields: readonly (readonly [string, WireType])[] }
  >
>;
export declare function invokeBinding(
  name: string,
  inputType: WireType,
  outputType: WireType,
  value: unknown,
  invoke?: BackendInvoke,
  schema?: Schema,
): Promise<unknown>;
export declare function checkedBinding<T>(
  name: string,
  inputType: WireType,
  outputType: WireType,
  value: unknown,
  call: (input: unknown) => unknown,
  schema?: Schema,
): Promise<T>;
