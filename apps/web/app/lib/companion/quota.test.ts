import { describe, expect, test } from "bun:test";
import { MemoryQuotaStore, quotaKeys } from "./quota";
import { quotaStoreContract } from "./quota.contract";
import { nextUtcMidnight, utcDay } from "./time";

describe("UTC day keys", () => {
  test("roll over at 00:00 UTC regardless of the server's zone", () => {
    const now = new Date("2026-11-30T23:59:30Z");
    expect(utcDay(now)).toBe("2026-11-30");
    expect(nextUtcMidnight(now).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(quotaKeys.quota("abc", utcDay(now))).toBe("mille:quota:abc:2026-11-30");
  });
});

quotaStoreContract("MemoryQuotaStore", () => new MemoryQuotaStore());
