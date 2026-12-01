import { describe, expect, test } from "bun:test";
import { type ContextPayload, signContext, verifyContext } from "./context-token";

const CURRENT = "c".repeat(40);
const PREVIOUS = "p".repeat(40);
const secrets = { current: CURRENT, previous: null };
const expected = { day: "2026-11-30", keyPrefix: "0123456789abcdef" };
const payload: ContextPayload = {
  d: expected.day,
  k: expected.keyPrefix,
  c: "projects",
  s: ["project:a", "post:b#2"],
};

describe("context token", () => {
  test("round-trips for the same identity on the same UTC day", () => {
    expect(verifyContext(signContext(payload, CURRENT), secrets, expected)).toEqual(payload);
  });

  test("rejects a tampered payload or signature", () => {
    const token = signContext(payload, CURRENT);
    const [v, body, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...payload, s: ["contact:main"] })).toString(
      "base64url",
    );
    expect(verifyContext([v, forged, sig].join("."), secrets, expected)).toBeNull();
    expect(verifyContext([v, body, `${sig}A`].join("."), secrets, expected)).toBeNull();
    expect(verifyContext("v1.e30", secrets, expected)).toBeNull();
  });

  test("is bound to its identity and expires at the UTC day rollover", () => {
    const token = signContext(payload, CURRENT);
    expect(
      verifyContext(token, secrets, { ...expected, keyPrefix: "fedcba9876543210" }),
    ).toBeNull();
    expect(verifyContext(token, secrets, { ...expected, day: "2026-12-01" })).toBeNull();
  });

  test("rejects well-signed payloads that break the schema", () => {
    const tooMany = { ...payload, s: Array.from({ length: 7 }, (_, i) => `post:${i}`) };
    expect(verifyContext(signContext(tooMany, CURRENT), secrets, expected)).toBeNull();
  });

  test("still verifies tokens signed with the previous secret during rotation", () => {
    const token = signContext(payload, PREVIOUS);
    expect(verifyContext(token, secrets, expected)).toBeNull();
    expect(verifyContext(token, { current: CURRENT, previous: PREVIOUS }, expected)).toEqual(
      payload,
    );
  });
});
