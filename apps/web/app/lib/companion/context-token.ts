import { z } from "zod";
import { LIMITS, type Secrets } from "./config";
import { hmacBase64Url, safeEqual } from "./crypto";

/**
 * Signed short-context token for follow-up questions (plan §48, D-16).
 *
 * It replaces a server-side conversation store: the browser carries the
 * previous answer's topic and sources, and the server trusts them only after
 * checking the signature, the identity, and the UTC day.
 */

export interface ContextPayload {
  /** UTC day the token was issued. */
  d: string;
  /** First 16 hex characters of the identity's store key. */
  k: string;
  /** Category of the previous answer. */
  c: string;
  /** Source ids cited by the previous answer, best first. */
  s: string[];
}

const PayloadSchema = z.strictObject({
  d: z.iso.date(),
  k: z.string().regex(/^[0-9a-f]{16}$/),
  c: z.string().max(32),
  s: z.array(z.string().min(1).max(96)).max(LIMITS.maxContextSources),
});

function signature(secret: string, body: string): string {
  return hmacBase64Url(secret, `mille-ctx.v1.${body}`);
}

export function signContext(payload: ContextPayload, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `v1.${body}.${signature(secret, body)}`;
}

export function verifyContext(
  token: string,
  secrets: Secrets,
  expected: { day: string; keyPrefix: string },
): ContextPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return null;
  const [, body = "", sig = ""] = parts;
  const valid =
    safeEqual(sig, signature(secrets.current, body)) ||
    (secrets.previous !== null && safeEqual(sig, signature(secrets.previous, body)));
  if (!valid) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const parsed = PayloadSchema.safeParse(decoded);
  if (!parsed.success) return null;
  if (parsed.data.d !== expected.day || parsed.data.k !== expected.keyPrefix) return null;
  return parsed.data;
}
