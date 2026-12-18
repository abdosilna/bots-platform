/**
 * Pairing-code request, isolated so its timing rules can be tested without
 * touching WhatsApp.
 *
 * Rule: one explicit user attempt (one startWhatsApp call) makes exactly ONE
 * upstream requestPairingCode call, and only once the socket reports open.
 * There is no retry loop here on purpose: every extra call is a real request
 * to WhatsApp for the user's number, so the retry decision belongs to the
 * person, not to us.
 */
export interface PairingSocket {
  ws?: { isOpen?: boolean; readyState?: number };
  requestPairingCode(phone: string): Promise<string>;
}

export interface PairingOptions {
  waitMs?: number;
  isOpen?: (sock: PairingSocket) => boolean;
  sleep?: (ms: number) => Promise<void>;
}

const defaultIsOpen = (sock: PairingSocket) =>
  Boolean(sock?.ws?.isOpen || sock?.ws?.readyState === 1);

export async function waitForSocketOpen(sock: PairingSocket, options: PairingOptions = {}): Promise<boolean> {
  const waitMs = options.waitMs ?? 20000;
  const isOpen = options.isOpen ?? defaultIsOpen;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const until = Date.now() + waitMs;
  for (;;) {
    if (isOpen(sock)) return true;
    if (Date.now() >= until) return false;
    await sleep(400);
  }
}

export async function requestPairingCodeOnce(
  sock: PairingSocket,
  phone: string,
  options: PairingOptions = {}
): Promise<string> {
  await waitForSocketOpen(sock, options);
  const digits = String(phone).replace(/\D/g, '');
  return sock.requestPairingCode(digits);
}
