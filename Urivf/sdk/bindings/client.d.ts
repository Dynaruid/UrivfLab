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
  | readonly ['Vec' | 'Option', WireType];
export declare function invokeBinding(
  name: string,
  inputType: WireType,
  outputType: WireType,
  value: unknown,
  invoke?: BackendInvoke,
): Promise<unknown>;
