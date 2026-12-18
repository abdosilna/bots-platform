/**
 * What a connection card is allowed to show about pairing.
 *
 * The bug this prevents: a pairing code or QR that was issued once stayed on
 * the card after it expired or after the socket that created it went away, so
 * the dashboard kept offering a code WhatsApp would reject as invalid or
 * expired. The rules here are deliberately narrow:
 *  - a pairing code is shown only while it is unexpired and the connection is
 *    actually a pairing-code connection;
 *  - a QR is shown only for QR connections;
 *  - an expired code is reported as expired, so the UI can say so and offer a
 *    fresh request instead of showing a dead code.
 */

export interface PairingStateRow {
  method?: string | null;
  status?: string | null;
  pairing_code?: string | null;
  pairing_expires_at?: string | null;
  qr_data?: string | null;
}

export interface PairingView {
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  pairingExpired: boolean;
  qrData: string | null;
}

export function visiblePairing(row: PairingStateRow, nowMs: number = Date.now()): PairingView {
  const expiresAt = row.pairing_expires_at ?? null;
  const expiresMs = expiresAt ? Date.parse(expiresAt) : NaN;
  const hasCode = Boolean(row.pairing_code);
  const expired = hasCode ? !Number.isFinite(expiresMs) || expiresMs <= nowMs : false;
  const isPairing = row.method !== 'qr';
  const showCode = isPairing && hasCode && !expired;
  return {
    pairingCode: showCode ? (row.pairing_code as string) : null,
    pairingExpiresAt: expiresAt,
    pairingExpired: expired,
    qrData: !isPairing ? (row.qr_data ?? null) : null,
  };
}
