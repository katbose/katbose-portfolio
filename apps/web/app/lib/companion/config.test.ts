import { describe, expect, test } from "bun:test";
import { isServingAvailable, readCompanionConfig } from "./config";

const SECRET = "s".repeat(32);

describe("readCompanionConfig", () => {
  test("is off unless MILLE_ENABLED is 1 or true", () => {
    expect(readCompanionConfig({}).enabled).toBe(false);
    expect(readCompanionConfig({ MILLE_ENABLED: "yes" }).enabled).toBe(false);
    expect(readCompanionConfig({ MILLE_ENABLED: "TRUE" }).enabled).toBe(true);
    expect(readCompanionConfig({ MILLE_ENABLED: "1" }).enabled).toBe(true);
  });

  test("reads limits and reports invalid values instead of guessing", () => {
    const config = readCompanionConfig({ MILLE_DAILY_AI_LIMIT: "5" });
    expect(config.dailyAnswerLimit).toBe(5);
    expect(config.problems).toEqual([]);
    expect(readCompanionConfig({ MILLE_DAILY_AI_LIMIT: "three" }).problems).toHaveLength(1);
    expect(readCompanionConfig({ MILLE_DAILY_SUBMISSION_LIMIT: "2" }).problems).toHaveLength(1);
  });

  test("uses an ephemeral secret locally but requires a real one on Vercel", () => {
    expect(readCompanionConfig({}).ephemeralSecret).toBe(true);
    expect(readCompanionConfig({ VERCEL_ENV: "preview" }).problems).toContain(
      "MILLE_HMAC_SECRET is required on Vercel deployments",
    );
    expect(readCompanionConfig({ MILLE_HMAC_SECRET: "short" }).problems).toHaveLength(1);
    expect(readCompanionConfig({ MILLE_HMAC_SECRET: SECRET }).ephemeralSecret).toBe(false);
  });
});

describe("isServingAvailable", () => {
  const on = { MILLE_ENABLED: "1", MILLE_HMAC_SECRET: SECRET };

  test("serves locally and on previews with the local stand-ins", () => {
    expect(isServingAvailable(readCompanionConfig(on), true)).toBe(true);
    expect(isServingAvailable(readCompanionConfig({ ...on, VERCEL_ENV: "preview" }), true)).toBe(
      true,
    );
  });

  test("refuses production with local stand-ins, and any misconfiguration", () => {
    const production = readCompanionConfig({ ...on, VERCEL_ENV: "production" });
    expect(isServingAvailable(production, true)).toBe(false);
    expect(isServingAvailable(production, false)).toBe(true);
    expect(
      isServingAvailable(readCompanionConfig({ ...on, MILLE_DAILY_AI_LIMIT: "0" }), true),
    ).toBe(false);
  });
});

describe("service settings", () => {
  const upstash = {
    UPSTASH_REDIS_REST_URL: "https://cat.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "t",
  };
  const gateway = {
    CLOUDFLARE_AI_GATEWAY_URL: "https://gateway.ai.cloudflare.com/v1/a/g/compat",
    CLOUDFLARE_AI_GATEWAY_TOKEN: "t",
    MILLE_AI_MODEL: "google-ai-studio/gemini-2.5-flash-lite",
  };

  test("are read as complete groups", () => {
    const config = readCompanionConfig({ ...upstash, ...gateway });
    expect(config.upstash).toEqual({ url: "https://cat.upstash.io", token: "t" });
    expect(config.gateway?.model).toBe("google-ai-studio/gemini-2.5-flash-lite");
    expect(config.problems).toEqual([]);
    expect(readCompanionConfig({}).upstash).toBeNull();
  });

  test("a partial group or a plain-HTTP URL is a problem, not a silent fallback", () => {
    const partial = readCompanionConfig({ ...gateway, MILLE_AI_MODEL: "" });
    expect(partial.gateway).toBeNull();
    expect(partial.problems).toEqual([
      "CLOUDFLARE_AI_GATEWAY_URL, CLOUDFLARE_AI_GATEWAY_TOKEN, MILLE_AI_MODEL must be set together",
    ]);
    const insecure = readCompanionConfig({ ...upstash, UPSTASH_REDIS_REST_URL: "http://cat" });
    expect(insecure.upstash).toBeNull();
    expect(insecure.problems).toEqual(["UPSTASH_REDIS_REST_URL must be an https:// URL"]);
  });

  test("Turnstile needs its site key, or a challenged visitor could never answer", () => {
    expect(readCompanionConfig({ TURNSTILE_SECRET_KEY: "s" }).problems).toEqual([
      "TURNSTILE_SECRET_KEY, TURNSTILE_SITE_KEY must be set together",
    ]);
    expect(
      readCompanionConfig({ TURNSTILE_SECRET_KEY: "s", TURNSTILE_SITE_KEY: "k" }).turnstile,
    ).toEqual({ secret: "s", siteKey: "k" });
  });
});
