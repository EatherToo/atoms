const encoder = new TextEncoder();

/**
 * Compares two strings without short-circuiting on the first differing byte.
 * Length is folded into the accumulated difference so callers do not leak it
 * through an early return.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

export function verifySecret(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  if (typeof provided !== "string" || typeof expected !== "string" || expected.length === 0) {
    return false;
  }
  return timingSafeEqual(provided, expected);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

export function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

/** 32 random bytes, rendered as 64 lowercase hex characters. */
export function generateOwnerToken(): string {
  return randomHex(32);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return bytesToHex(new Uint8Array(digest));
}

export function hashOwnerToken(token: string): Promise<string> {
  return sha256Hex(token);
}

export async function verifyOwnerToken(
  token: string | null | undefined,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (typeof token !== "string" || !storedHash) return false;
  const computed = await hashOwnerToken(token);
  return timingSafeEqual(computed, storedHash);
}
