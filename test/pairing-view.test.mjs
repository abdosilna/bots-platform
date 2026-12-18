import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visiblePairing } from '../dist-server/lib/pairingState.js';

/** What a card may show about pairing, including the expired case. */

const NOW = Date.parse('2026-12-18T20:00:00Z');

test('pairing view: a live code is shown while it is unexpired', () => {
  const view = visiblePairing({ method: 'pairing', pairing_code: 'ABCD-1234', pairing_expires_at: '2026-12-18T20:04:00Z' }, NOW);
  assert.equal(view.pairingCode, 'ABCD-1234');
  assert.equal(view.pairingExpired, false);
});

test('pairing view: an expired code is hidden and reported as expired', () => {
  const view = visiblePairing({ method: 'pairing', pairing_code: 'OLD-CODE', pairing_expires_at: '2026-12-18T19:59:00Z' }, NOW);
  assert.equal(view.pairingCode, null, 'a dead code must not be offered');
  assert.equal(view.pairingExpired, true, 'the UI can say it expired instead');
});

test('pairing view: a code with no expiry is treated as expired, not as valid forever', () => {
  const view = visiblePairing({ method: 'pairing', pairing_code: 'NO-EXPIRY', pairing_expires_at: null }, NOW);
  assert.equal(view.pairingCode, null);
  assert.equal(view.pairingExpired, true);
});

test('pairing view: a QR connection never shows a pairing code, and vice versa', () => {
  const qr = visiblePairing({ method: 'qr', pairing_code: 'X', pairing_expires_at: '2030-01-01T00:00:00Z', qr_data: 'data:image/png;base64,AAA' }, NOW);
  assert.equal(qr.pairingCode, null);
  assert.equal(qr.qrData, 'data:image/png;base64,AAA');
  const pairing = visiblePairing({ method: 'pairing', qr_data: 'data:image/png;base64,BBB' }, NOW);
  assert.equal(pairing.qrData, null, 'a pairing-code connection must not show a QR');
});

test('pairing view: nothing is shown for a connection with no pairing artefacts', () => {
  const view = visiblePairing({ method: 'pairing', pairing_code: null, qr_data: null }, NOW);
  assert.deepEqual(view, { pairingCode: null, pairingExpiresAt: null, pairingExpired: false, qrData: null });
});
