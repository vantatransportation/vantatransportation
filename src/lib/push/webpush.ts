import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign, type ECDH } from "node:crypto";

/**
 * Minimal standards-based Web Push sender (no third-party notification service, no extra dependency):
 *  - payload encryption: RFC 8291 (aes128gcm content encoding, RFC 8188),
 *  - sender identification: VAPID (RFC 8292, ES256 JWT).
 * The browser's own push service (FCM for Chrome, Mozilla autopush, Apple) carries the message; that is how every browser works.
 */
export interface PushSubscriptionKeys { endpoint: string; p256dh: string; auth: string }
export interface VapidConfig { subject: string; publicKey: string; privateKey: string }
export interface PushResult { ok: boolean; status: number; gone: boolean }

const RECORD_SIZE = 4096;
const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

/** True if the base64url string is a valid uncompressed P-256 public key (a point on the curve). */
export function isValidP256Key(p256dh: string): boolean {
  try {
    const raw = fromB64u(p256dh);
    if (raw.length !== 65 || raw[0] !== 0x04) return false;
    const probe = createECDH("prime256v1"); probe.generateKeys();
    probe.computeSecret(raw); // throws if the point is not on the curve
    return true;
  } catch { return false; }
}

/** The public key that belongs to a VAPID private key (base64url, 65 bytes). */
export function publicKeyFor(privateKey: string): string {
  const e = createECDH("prime256v1"); e.setPrivateKey(fromB64u(privateKey)); return b64u(e.getPublicKey());
}

/** RFC 8291 encryption. `opts` exists only so tests can pin the salt and the sender key. */
export function encryptPayload(plaintext: Buffer, sub: { p256dh: string; auth: string }, opts: { salt?: Buffer; ecdh?: ECDH } = {}): Buffer {
  if (plaintext.length > RECORD_SIZE - 17 - 1) throw new Error("Push payload too large");
  const uaPublic = fromB64u(sub.p256dh);
  const authSecret = fromB64u(sub.auth);
  const ecdh = opts.ecdh ?? (() => { const e = createECDH("prime256v1"); e.generateKeys(); return e; })();
  const asPublic = ecdh.getPublicKey();
  const salt = opts.salt ?? randomBytes(16);
  const secret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([0x02])])), cipher.final(), cipher.getAuthTag()]); // 0x02 = final record delimiter
  const header = Buffer.alloc(21); salt.copy(header, 0); header.writeUInt32BE(RECORD_SIZE, 16); header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, body]);
}

/** VAPID `Authorization` header value for one push service origin. */
export function vapidAuthorization(endpoint: string, vapid: VapidConfig, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const aud = new URL(endpoint).origin;
  const enc = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${enc({ typ: "JWT", alg: "ES256" })}.${enc({ aud, exp: nowSeconds + 12 * 3600, sub: vapid.subject })}`;
  const pub = fromB64u(vapid.publicKey);
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: vapid.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) } });
  const sig = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${vapid.publicKey}`;
}

export interface SendOptions { ttlSeconds?: number; topic?: string; timeoutMs?: number; fetchImpl?: typeof fetch }

/** Sends one encrypted message. Never throws. `gone` means the subscription is permanently invalid (404/410) and should be deleted. */
export async function sendWebPush(sub: PushSubscriptionKeys, payload: object, vapid: VapidConfig, o: SendOptions = {}): Promise<PushResult> {
  try {
    const body = encryptPayload(Buffer.from(JSON.stringify(payload)), sub);
    const headers: Record<string, string> = {
      Authorization: vapidAuthorization(sub.endpoint, vapid), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      TTL: String(o.ttlSeconds ?? 86400), Urgency: "high",
    };
    if (o.topic && /^[A-Za-z0-9_-]{1,32}$/.test(o.topic)) headers.Topic = o.topic; // a repeat with the same topic replaces the queued one
    const res = await (o.fetchImpl ?? fetch)(sub.endpoint, { method: "POST", headers, body: new Uint8Array(body), redirect: "manual", signal: AbortSignal.timeout(o.timeoutMs ?? 5000) });
    return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { ok: false, status: 0, gone: false };
  }
}
