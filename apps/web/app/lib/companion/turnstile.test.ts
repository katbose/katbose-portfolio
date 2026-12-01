import { describe, expect, test } from "bun:test";
import { TURNSTILE_VERIFY_URL, verifyTurnstile } from "./turnstile";

describe("verifyTurnstile", () => {
  test("posts the token and secret to Cloudflare and trusts only success: true", async () => {
    let seen: { url: string; body: string } | undefined;
    const ok = await verifyTurnstile("token-1", "secret-1", async (url, init) => {
      seen = { url, body: String(init.body) };
      return Response.json({ success: true });
    });
    expect(ok).toBe(true);
    expect(seen?.url).toBe(TURNSTILE_VERIFY_URL);
    expect(seen?.body).toBe("secret=secret-1&response=token-1");

    const denied = await verifyTurnstile("t", "s", async () => Response.json({ success: false }));
    expect(denied).toBe(false);
  });

  test("an unreachable or failing verifier never waves a session through", async () => {
    expect(await verifyTurnstile("t", "s", () => Promise.reject(new Error("offline")))).toBe(false);
    expect(await verifyTurnstile("t", "s", async () => new Response("nope", { status: 500 }))).toBe(
      false,
    );
  });
});
