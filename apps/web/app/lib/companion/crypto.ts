import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** HMAC-SHA256 of `message`, keyed by `secret`. */
export function hmac(secret: string, message: string): Buffer {
  return createHmac("sha256", secret).update(message).digest();
}

export function hmacBase64Url(secret: string, message: string): string {
  return hmac(secret, message).toString("base64url");
}

export function hmacHex(secret: string, message: string): string {
  return hmac(secret, message).toString("hex");
}

/** Constant-time string comparison; unequal lengths compare false. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}
