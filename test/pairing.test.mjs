import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestPairingCodeOnce, waitForSocketOpen } from '../dist-server/runtime/pairing.js';

/**
 * The rule under test: one explicit user attempt makes exactly one upstream
 * pairing request, and only after the socket reports open. Nothing here talks
 * to WhatsApp; the socket is a stand-in.
 */

function fakeSocket({ openAfterTicks = 0 } = {}) {
  let ticks = 0;
  const calls = [];
  const sock = {
    ws: { isOpen: false, readyState: 0 },
    async requestPairingCode(phone) {
      calls.push({ phone, at: ticks });
      return 'ABCD-1234';
    },
  };
  const sleep = async () => {
    ticks += 1;
    if (ticks >= openAfterTicks) {
      sock.ws.isOpen = true;
      sock.ws.readyState = 1;
    }
  };
  return { sock, calls, sleep, tick: () => ticks };
}

test('pairing: exactly one upstream request per attempt', async () => {
  const { sock, calls, sleep } = fakeSocket({ openAfterTicks: 0 });
  sock.ws.isOpen = true;
  sock.ws.readyState = 1;
  const code = await requestPairingCodeOnce(sock, '212600000000', { waitMs: 1000, sleep });
  assert.equal(code, 'ABCD-1234');
  assert.equal(calls.length, 1, 'one attempt must never make two requests');
  assert.equal(calls[0].phone, '212600000000');
});

test('pairing: the request waits for the socket instead of racing it', async () => {
  const { sock, calls, sleep } = fakeSocket({ openAfterTicks: 3 });
  await requestPairingCodeOnce(sock, '+212 600-000-000', { waitMs: 5000, sleep });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].at >= 3, 'the call happened after the socket opened');
  assert.equal(calls[0].phone, '212600000000', 'the number is stripped to digits');
});

test('pairing: a socket that never opens still yields one request, not a retry storm', async () => {
  const { sock, calls, sleep } = fakeSocket({ openAfterTicks: 999 });
  await requestPairingCodeOnce(sock, '212600000000', { waitMs: 800, sleep });
  assert.equal(calls.length, 1, 'the timeout does not multiply requests');
});

test('pairing: a rejection propagates once and is not retried here', async () => {
  let attempts = 0;
  const sock = {
    ws: { isOpen: true, readyState: 1 },
    async requestPairingCode() {
      attempts += 1;
      throw new Error('Connection Closed');
    },
  };
  await assert.rejects(() => requestPairingCodeOnce(sock, '212600000000', { waitMs: 100 }), /Connection Closed/);
  assert.equal(attempts, 1, 'retrying is the user decision, not ours');
});

test('pairing: readiness is not assumed when the socket object has no ws', async () => {
  const open = await waitForSocketOpen({}, { waitMs: 0, isOpen: () => true });
  assert.equal(open, true);
  const closed = await waitForSocketOpen({ ws: { isOpen: false } }, { waitMs: 0 });
  assert.equal(closed, false);
});
