// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { devCertificate } from '../src/dev-certificate.mjs';
import { removeDirectory } from '../src/publication.mjs';

const timeout = 1_200_000;
const DAY = 86_400_000;
const temporary = fs.realpathSync.native(os.tmpdir());
let app, file;
beforeEach(() => {
  app = fs.mkdtempSync(path.join(temporary, 'urivf-dev-certificate-'));
  file = path.join(app, '.urivf', 'dev-https.pem');
});
afterEach(() => removeDirectory(app, temporary));

test('the certificate names the address a phone opens', { timeout }, () => {
  for (const [host, others] of [
    ['192.168.0.5', ['192.168.0.6']],
    ['fe80::1:2', ['fe80::1:3']],
    ['::ffff:10.0.0.1', []],
    ['2001:db8:1:2:3:4:5:6', []],
    ['mac.local', ['other.local']],
  ]) {
    const { key, cert } = devCertificate(app, host);
    const certificate = new X509Certificate(cert);
    const names = (name) => (isIP(name) ? certificate.checkIP(name) : certificate.checkHost(name));
    for (const name of ['localhost', '127.0.0.1', host]) assert.ok(names(name), name);
    for (const name of others) assert.equal(names(name), undefined, name);
    assert.ok(certificate.verify(certificate.publicKey), 'signed by itself');
    assert.ok(certificate.checkPrivateKey(createPrivateKey(key)));
    assert.deepEqual(certificate.keyUsage, ['1.3.6.1.5.5.7.3.1'], 'for servers only');
    assert.ok(certificate.validFromDate.getTime() < Date.now() - DAY / 2);
    assert.ok(certificate.validToDate.getTime() > Date.now() + 80 * DAY);
  }
});

test('a server on every address has them all in its certificate', { timeout }, () => {
  const certificate = new X509Certificate(devCertificate(app, '0.0.0.0').cert);
  for (const { address, family } of Object.values(os.networkInterfaces()).flat())
    if (family === 'IPv4') assert.ok(certificate.checkIP(address), address);
});

test('a browser that accepted the certificate is not asked again', { timeout }, () => {
  const first = devCertificate(app, '192.168.0.5').cert;
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(devCertificate(app, '192.168.0.5').cert, first);
  assert.equal(devCertificate(app, '127.0.0.1').cert, first, 'it has that name too');
  const moved = devCertificate(app, '192.168.0.6').cert;
  assert.notEqual(moved, first);
  fs.writeFileSync(file, moved.slice(0, 200));
  const repaired = devCertificate(app, '192.168.0.6').cert;
  assert.ok(new X509Certificate(repaired).checkIP('192.168.0.6'));
  assert.equal(fs.readFileSync(file, 'utf8'), repaired);
});

test('a certificate that runs out is replaced', { timeout }, (t) => {
  const first = devCertificate(app, '192.168.0.5').cert;
  const { validToDate } = new X509Certificate(first);
  t.mock.timers.enable({ apis: ['Date'], now: validToDate.getTime() - DAY / 2 });
  assert.notEqual(devCertificate(app, '192.168.0.5').cert, first);
});
