// SPDX-License-Identifier: BSD-3-Clause
export async function loadSkSL(name) {
  const response = await fetch(new URL(`./${name}.sksl`, import.meta.url));
  if (!response.ok) throw new Error(`Cannot load ${name}.sksl (HTTP ${response.status})`);
  return response.text();
}
