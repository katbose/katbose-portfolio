import { describe, expect, test } from "bun:test";
import { MemoryQuotaStore } from "./quota";
import { UpstashQuotaStore } from "./quota-upstash";
import { createCompanionDeps } from "./runtime";

const base = { MILLE_ENABLED: "1", MILLE_HMAC_SECRET: "s".repeat(40) };
const upstash = { UPSTASH_REDIS_REST_URL: "https://cat.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" };
const gateway = {
  CLOUDFLARE_AI_GATEWAY_URL: "https://gateway.ai.cloudflare.com/v1/a/g/compat",
  CLOUDFLARE_AI_GATEWAY_TOKEN: "t",
  MILLE_AI_MODEL: "google-ai-studio/gemini-2.5-flash-lite",
};

describe("createCompanionDeps", () => {
  test("uses the local stand-ins until services are configured", () => {
    const deps = createCompanionDeps(base);
    expect(deps.store).toBeInstanceOf(MemoryQuotaStore);
    expect(deps.provider.name).toBe("local-extractive");
    expect(deps.available).toBe(true);
  });

  test("swaps in Upstash and AI Gateway when configured", () => {
    const deps = createCompanionDeps({ ...base, ...upstash, ...gateway });
    expect(deps.store).toBeInstanceOf(UpstashQuotaStore);
    expect(deps.provider.name).toBe("ai-gateway");
  });

  test("production serves only once neither stand-in remains", () => {
    const production = { ...base, VERCEL_ENV: "production" };
    expect(createCompanionDeps(production).available).toBe(false);
    expect(createCompanionDeps({ ...production, ...upstash }).available).toBe(false);
    expect(createCompanionDeps({ ...production, ...gateway }).available).toBe(false);
    expect(createCompanionDeps({ ...production, ...upstash, ...gateway }).available).toBe(true);
  });
});
