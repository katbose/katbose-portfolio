import { describe, expect, test } from "bun:test";
import { LIMITS } from "./config";
import {
  encodeIdentityCookie,
  identityCookieName,
  quotaKey,
  resolveIdentity,
  verifyIdentityCookie,
} from "./identity";

const CURRENT = "c".repeat(40);
const PREVIOUS = "p".repeat(40);
const secrets = { current: CURRENT, previous: null };
const NOW = new Date("2026-11-30T12:00:00Z");
const NOW_S = Math.floor(NOW.getTime() / 1000);
const ID = "0123456789abcdef0123456789abcdef";

function cookieValue(setCookie: string | null): string {
  return setCookie?.split(";")[0]?.split("=").slice(1).join("=") ?? "";
}

describe("identity cookie", () => {
  test("round-trips and is not renewed while plenty of lifetime remains", () => {
    const exp = NOW_S + LIMITS.cookieMaxAgeSeconds;
    const verified = verifyIdentityCookie(encodeIdentityCookie(ID, exp, CURRENT), secrets, NOW_S);
    expect(verified).toEqual({ id: ID, exp, renew: false });
  });

  test("rejects a tampered id, expiry, or signature", () => {
    const exp = NOW_S + 1000;
    const value = encodeIdentityCookie(ID, exp, CURRENT);
    const [v, id, e, sig] = value.split(".");
    const otherId = `f${ID.slice(1)}`;
    expect(verifyIdentityCookie([v, otherId, e, sig].join("."), secrets, NOW_S)).toBeNull();
    expect(
      verifyIdentityCookie([v, id, String(exp + 1), sig].join("."), secrets, NOW_S),
    ).toBeNull();
    expect(verifyIdentityCookie(`${value}x`, secrets, NOW_S)).toBeNull();
    expect(
      verifyIdentityCookie(encodeIdentityCookie(ID, exp, "x".repeat(40)), secrets, NOW_S),
    ).toBeNull();
    expect(verifyIdentityCookie("garbage", secrets, NOW_S)).toBeNull();
  });

  test("rejects expired cookies and expiries beyond the maximum age", () => {
    expect(
      verifyIdentityCookie(encodeIdentityCookie(ID, NOW_S, CURRENT), secrets, NOW_S),
    ).toBeNull();
    const tooLong = NOW_S + LIMITS.cookieMaxAgeSeconds + 60;
    expect(
      verifyIdentityCookie(encodeIdentityCookie(ID, tooLong, CURRENT), secrets, NOW_S),
    ).toBeNull();
  });

  test("asks for renewal when close to expiry", () => {
    const exp = NOW_S + LIMITS.cookieRenewBelowSeconds - 1;
    expect(
      verifyIdentityCookie(encodeIdentityCookie(ID, exp, CURRENT), secrets, NOW_S)?.renew,
    ).toBe(true);
  });

  test("accepts the previous secret during rotation and asks for re-signing", () => {
    const exp = NOW_S + LIMITS.cookieMaxAgeSeconds;
    const value = encodeIdentityCookie(ID, exp, PREVIOUS);
    expect(verifyIdentityCookie(value, secrets, NOW_S)).toBeNull();
    expect(verifyIdentityCookie(value, { current: CURRENT, previous: PREVIOUS }, NOW_S)).toEqual({
      id: ID,
      exp,
      renew: true,
    });
  });

  test("uses the __Host- prefix only over HTTPS", () => {
    expect(identityCookieName(true)).toBe("__Host-mille_id");
    expect(identityCookieName(false)).toBe("mille_id");
  });
});

describe("resolveIdentity", () => {
  test("keeps a valid cookie identity without re-issuing it", () => {
    const value = encodeIdentityCookie(ID, NOW_S + LIMITS.cookieMaxAgeSeconds, CURRENT);
    const identity = resolveIdentity({
      cookieValue: value,
      visitorId: null,
      secrets,
      now: NOW,
      secure: true,
    });
    expect(identity.id).toBe(ID);
    expect(identity.fromCookie).toBe(true);
    expect(identity.setCookie).toBeNull();
  });

  test("recovers the same identity from the same fingerprint, without storing it", () => {
    const visitorId = "a1b2c3d4e5f6a7b8c9d0";
    const first = resolveIdentity({
      cookieValue: null,
      visitorId,
      secrets,
      now: NOW,
      secure: true,
    });
    const again = resolveIdentity({
      cookieValue: null,
      visitorId,
      secrets,
      now: NOW,
      secure: true,
    });
    expect(again.id).toBe(first.id);
    expect(first.id).not.toContain(visitorId);
    expect(first.fromCookie).toBe(false);
    expect(cookieValue(first.setCookie)).toContain(first.id);
  });

  test("issues a fresh random identity when there is nothing to recover", () => {
    const a = resolveIdentity({
      cookieValue: null,
      visitorId: null,
      secrets,
      now: NOW,
      secure: false,
    });
    const b = resolveIdentity({
      cookieValue: null,
      visitorId: null,
      secrets,
      now: NOW,
      secure: false,
    });
    expect(a.id).not.toBe(b.id);
    expect(a.setCookie).toStartWith("mille_id=v1.");
    expect(a.setCookie).toContain("HttpOnly");
    expect(a.setCookie).toContain("SameSite=Strict");
    expect(a.setCookie).not.toContain("Secure");
  });

  test("marks HTTPS cookies Secure", () => {
    const identity = resolveIdentity({
      cookieValue: null,
      visitorId: null,
      secrets,
      now: NOW,
      secure: true,
    });
    expect(identity.setCookie).toStartWith("__Host-mille_id=v1.");
    expect(identity.setCookie).toContain("; Secure");
  });

  test("never uses the cookie id itself as the store key", () => {
    const key = quotaKey(ID, CURRENT);
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(key).not.toBe(ID);
    expect(quotaKey(ID, PREVIOUS)).not.toBe(key);
  });
});
