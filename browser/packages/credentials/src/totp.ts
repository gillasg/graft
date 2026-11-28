import { createHmac } from "node:crypto";

// RFC 6238 time-based one-time codes (HMAC-SHA1, 30-second steps), from a base32 secret or an
// otpauth:// URI as sites show them under their QR code. The code is made in the daemon and only
// the engine types it; agent code never sees the secret or the code.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error("INVALID_TOTP_SECRET");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The base32 secret in an `otpauth://totp/...?secret=` URI, or the text itself. */
export function totpSecretOf(text: string): string {
  const trimmed = text.trim();
  if (!/^otpauth:/i.test(trimmed)) return trimmed.replace(/\s/g, "").toUpperCase();
  try {
    return (new URL(trimmed).searchParams.get("secret") ?? "").toUpperCase();
  } catch {
    return "";
  }
}

export function isTotpSecret(text: string): boolean {
  const secret = totpSecretOf(text);
  if (secret.length < 16) return false;
  try {
    return base32Decode(secret).length >= 10;
  } catch {
    return false;
  }
}

/** HOTP (RFC 4226) for one counter value with a raw key. */
export function hotp(key: Buffer, counter: number, digits = 6): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", key).update(message).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The TOTP code at a given time (milliseconds), 6 digits by default. */
export function totpCode(secret: string, at = Date.now(), digits = 6, step = 30): string {
  const key = base32Decode(totpSecretOf(secret));
  return hotp(key, Math.floor(at / 1000 / step), digits);
}
