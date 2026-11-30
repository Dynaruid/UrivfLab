// SPDX-License-Identifier: BSD-3-Clause

export function abortWhenAny(...sources: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(sources);
  const first = sources.find((source) => source.aborted);
  if (first) return first;
  const controller = new AbortController();
  for (const source of sources)
    source.addEventListener('abort', () => controller.abort(source.reason), {
      once: true,
      signal: controller.signal,
    });
  return controller.signal;
}
