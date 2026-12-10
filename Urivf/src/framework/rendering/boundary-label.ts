// SPDX-License-Identifier: BSD-3-Clause
/** Frame diagnostics name of a render class. Release builds minify constructor names,
 * so built-in classes declare a static `taffyBoundaryLabel`. A subclass without its
 * own label reports its nearest labeled ancestor followed by `+`. */
export function taffyBoundaryLabel(box: object): string {
  const concrete = Object.getPrototypeOf(box);
  for (
    let prototype = concrete;
    prototype && prototype !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    const type = prototype.constructor;
    if (type && Object.hasOwn(type, 'taffyBoundaryLabel')) {
      const label = String(type.taffyBoundaryLabel);
      return prototype === concrete ? label : label + '+';
    }
  }
  return '?' + (concrete?.constructor?.name ?? '');
}
