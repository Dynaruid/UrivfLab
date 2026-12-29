// SPDX-License-Identifier: BSD-3-Clause

/**
 * The page URL with another render profile, or without one for the app default. The URL alone
 * holds the choice, so the app returns to its default when it is opened anew, also after a
 * profile that could not open its GPU surface.
 */
export function renderProfileURL(profile: string | null): URL {
  const url = new URL(location.href);
  if (profile === null) url.searchParams.delete('profile');
  else url.searchParams.set('profile', profile);
  // Only Ganesh draws in the render worker, and the other renderers refuse that mode.
  if (profile !== null && !profile.startsWith('ganesh-')) url.searchParams.delete('renderMode');
  return url;
}

/** Whether this web engine can open the profile at all. */
export function renderProfileAvailable(profile: string): boolean {
  return !profile.endsWith('-webgpu') || 'gpu' in navigator;
}
