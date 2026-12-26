// SPDX-License-Identifier: BSD-3-Clause
import { browserBody, isDeviceFile } from './runtime/device-file.ts';
import type { DeviceFile } from './devices.ts';

export interface FetchInit extends Omit<RequestInit, 'body'> {
  /** A picked file is sent as it is, without passing through the page in a native app. */
  readonly body?: BodyInit | DeviceFile | null;
}

/**
 * The standard `fetch`, which a native app answers outside its WebView.
 *
 * A Web build calls the browser. A native build replaces this module: requests to other servers
 * then need neither CORS nor a CSP entry, and `Set-Cookie` and `Cookie` belong to the app.
 */
export async function fetch(input: RequestInfo | URL, init?: FetchInit): Promise<Response> {
  const body = init?.body;
  return globalThis.fetch(
    input,
    isDeviceFile(body) ? { ...init, body: await browserBody(body) } : (init as RequestInit),
  );
}
