import { LIMITS, type Secrets } from "./config";
import { hmacBase64Url, hmacHex, randomHex, safeEqual } from "./crypto";

/**
 * Browser identity for quota purposes (plan §13, decisions D-5 to D-8).
 *
 * The primary identity is a signed HttpOnly cookie. Without one, a FingerprintJS
 * `visitorId` lets a returning browser recover the same identity after its
 * cookies were cleared; otherwise a fresh random identity is issued. None of
 * this is a security boundary: the global ceiling and the challenge flow are.
 */

export interface Identity {
  /** Opaque 32-hex id carried in the cookie. Never used directly as a store key. */
  id: string;
  /** Store key derived from the id (D-8). */
  key: string;
  /** The request carried a valid identity cookie. */
  fromCookie: boolean;
  /** `Set-Cookie` value when the cookie must be issued or renewed. */
  setCookie: string | null;
}

export interface VerifiedCookie {
  id: string;
  exp: number;
  /** Re-issue: close to expiry, or signed with the previous secret. */
  renew: boolean;
}

const ID = /^[0-9a-f]{32}$/;
const EXPIRY = /^\d{1,12}$/;

export function identityCookieName(secure: boolean): string {
  // `__Host-` binds the cookie to this exact host over HTTPS. Browsers reject
  // the prefix on plain HTTP, so local development uses the bare name.
  return secure ? "__Host-mille_id" : "mille_id";
}

function signature(secret: string, id: string, exp: number): string {
  return hmacBase64Url(secret, `mille-id.v1.${id}.${exp}`);
}

export function encodeIdentityCookie(id: string, exp: number, secret: string): string {
  return `v1.${id}.${exp}.${signature(secret, id, exp)}`;
}

export function verifyIdentityCookie(
  value: string,
  secrets: Secrets,
  nowSeconds: number,
): VerifiedCookie | null {
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const [, id = "", expText = "", sig = ""] = parts;
  if (!ID.test(id) || !EXPIRY.test(expText)) return null;
  const exp = Number(expText);
  if (exp <= nowSeconds || exp > nowSeconds + LIMITS.cookieMaxAgeSeconds) return null;
  if (safeEqual(sig, signature(secrets.current, id, exp))) {
    return { id, exp, renew: exp - nowSeconds < LIMITS.cookieRenewBelowSeconds };
  }
  if (secrets.previous && safeEqual(sig, signature(secrets.previous, id, exp))) {
    return { id, exp, renew: true };
  }
  return null;
}

/** The store key for an identity. Rotating the current secret starts fresh counters. */
export function quotaKey(id: string, secret: string): string {
  return hmacHex(secret, `quota:${id}`).slice(0, 32);
}

export function serializeIdentityCookie(value: string, secure: boolean): string {
  const attributes = [
    `${identityCookieName(secure)}=${value}`,
    "Path=/",
    `Max-Age=${LIMITS.cookieMaxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

export function resolveIdentity(input: {
  cookieValue: string | null;
  visitorId: string | null;
  secrets: Secrets;
  now: Date;
  secure: boolean;
}): Identity {
  const nowSeconds = Math.floor(input.now.getTime() / 1000);
  const verified = input.cookieValue
    ? verifyIdentityCookie(input.cookieValue, input.secrets, nowSeconds)
    : null;

  let id: string;
  let issue: boolean;
  if (verified) {
    id = verified.id;
    issue = verified.renew;
  } else if (input.visitorId) {
    // Keyed, so the raw fingerprint is never stored or reversible from the id.
    id = hmacHex(input.secrets.current, `fp:${input.visitorId}`).slice(0, 32);
    issue = true;
  } else {
    id = randomHex(16);
    issue = true;
  }

  const exp = nowSeconds + LIMITS.cookieMaxAgeSeconds;
  return {
    id,
    key: quotaKey(id, input.secrets.current),
    fromCookie: verified !== null,
    setCookie: issue
      ? serializeIdentityCookie(encodeIdentityCookie(id, exp, input.secrets.current), input.secure)
      : null,
  };
}
