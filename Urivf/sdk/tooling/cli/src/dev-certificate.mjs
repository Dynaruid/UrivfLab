// SPDX-License-Identifier: BSD-3-Clause
// The certificate of `urivf dev --https`. It is signed by itself, so a browser asks once whether to
// go on. Node can read a certificate but not write one.
import fs from 'node:fs';
import {
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  X509Certificate,
} from 'node:crypto';
import { isIP, isIPv4 } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ensureDirectory } from './publication.mjs';

const DAY = 86_400_000;
const LIFETIME = 90 * DAY;

/** One DER value: its tag, its length and its content. */
function der(tag, ...parts) {
  const content = Buffer.concat(parts);
  const size = content.length;
  const length = size < 0x80 ? [size] : size < 0x100 ? [0x81, size] : [0x82, size >> 8, size & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), content]);
}
const sequence = (...parts) => der(0x30, ...parts);
const identifier = (hex) => der(0x06, Buffer.from(hex, 'hex'));
const ecdsaWithSha256 = sequence(identifier('2a8648ce3d040302'));
const commonName = '550403';
const subjectAltName = '551d11';
const extendedKeyUsage = '551d25';
const serverAuth = '2b06010505070301';

function addressBytes(address) {
  if (isIPv4(address)) return Buffer.from(address.split('.').map(Number));
  // A URL spells the address in groups only, with at most one `::`.
  const groups = (text) => (text ? text.split(':').map((group) => parseInt(group, 16)) : []);
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::').map(groups);
  const all = tail ? [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail] : head;
  return Buffer.from(all.flatMap((group) => [group >> 8, group & 255]));
}

function createCertificate(names) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = randomBytes(16);
  // Positive, and without a leading zero that would have to go.
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const name = sequence(
    der(0x31, sequence(identifier(commonName), der(0x0c, Buffer.from('Urivf dev server')))),
  );
  const time = (ms) =>
    der(
      0x17,
      Buffer.from(
        new Date(ms)
          .toISOString()
          .replace(/\.\d+|[-:T]/g, '')
          .slice(2),
      ),
    );
  const extension = (id, value) => sequence(identifier(id), der(0x04, value));
  const now = Date.now();
  const content = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ecdsaWithSha256,
    name,
    // The clock of the phone may be behind.
    sequence(time(now - DAY), time(now + LIFETIME)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(
      0xa3,
      sequence(
        extension(
          subjectAltName,
          sequence(
            ...names.map((name) =>
              isIP(name) ? der(0x87, addressBytes(name)) : der(0x82, Buffer.from(name)),
            ),
          ),
        ),
        extension(extendedKeyUsage, sequence(identifier(serverAuth))),
      ),
    ),
  );
  const signature = sign('sha256', content, privateKey);
  const certificate = sequence(content, ecdsaWithSha256, der(0x03, Buffer.from([0]), signature));
  return (
    new X509Certificate(certificate).toString() +
    privateKey.export({ type: 'pkcs8', format: 'pem' })
  );
}

/** Whether the file still serves all names for a day. It may have been cut off or edited. */
function serves(pem, names) {
  try {
    const certificate = new X509Certificate(pem);
    return (
      certificate.checkPrivateKey(createPrivateKey(pem)) &&
      certificate.validToDate.getTime() > Date.now() + DAY &&
      names.every((name) => (isIP(name) ? certificate.checkIP(name) : certificate.checkHost(name)))
    );
  } catch {
    return false;
  }
}

/**
 * The key and the certificate of a dev server that listens on `host`. They stay in the app's
 * `.urivf`, since a browser would ask again about a new certificate.
 */
export function devCertificate(app, host) {
  const everywhere = ['0.0.0.0', '::'].includes(host);
  const interfaces = Object.values(os.networkInterfaces()).flat();
  const hosts = everywhere
    ? interfaces.filter(({ family }) => family === 'IPv4').map(({ address }) => address)
    : [host];
  const names = [...new Set(['localhost', '127.0.0.1', ...hosts])];
  const file = path.join(ensureDirectory(path.join(app, '.urivf')), 'dev-https.pem');
  let pem = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!serves(pem, names)) {
    pem = createCertificate(names);
    fs.writeFileSync(file, pem, { mode: 0o600 });
  }
  return { key: pem, cert: pem };
}
