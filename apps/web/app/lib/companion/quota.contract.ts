import { describe, expect, test } from "bun:test";
import type { QuotaStore } from "./quota";

/**
 * The behaviour every `QuotaStore` must share, run against each implementation
 * by its own test file. Times are fixed, so the cases never depend on the clock.
 */
export function quotaStoreContract(name: string, makeStore: () => QuotaStore): void {
  const limits = { daily: 3, global: 100 };
  const NOW = new Date("2026-11-30T23:59:30Z");

  describe(`${name} (QuotaStore contract)`, () => {
    test("reserves up to the daily limit, then refuses", async () => {
      const store = makeStore();
      const remaining: number[] = [];
      for (let i = 0; i < 3; i++) {
        const result = await store.reserve("k", NOW, limits);
        if (!result.ok) throw new Error("expected a reservation");
        remaining.push(result.remaining);
      }
      expect(remaining).toEqual([2, 1, 0]);
      expect(await store.reserve("k", NOW, limits)).toEqual({
        ok: false,
        reason: "quota",
        remaining: 0,
      });
    });

    test("concurrent reservations cannot exceed the limit", async () => {
      const store = makeStore();
      const results = await Promise.all(
        Array.from({ length: 10 }, () => store.reserve("k", NOW, limits)),
      );
      expect(results.filter((result) => result.ok)).toHaveLength(3);
      expect(await store.used("k", NOW)).toBe(3);
    });

    test("refund returns the slot once; a committed reservation cannot be refunded", async () => {
      const store = makeStore();
      const first = await store.reserve("k", NOW, limits);
      const second = await store.reserve("k", NOW, limits);
      if (!first.ok || !second.ok) throw new Error("expected reservations");

      await store.refund(first.reservation);
      await store.refund(first.reservation);
      expect(await store.used("k", NOW)).toBe(1);

      await store.commit(second.reservation);
      await store.refund(second.reservation);
      expect(await store.used("k", NOW)).toBe(1);
    });

    test("the global ceiling applies across identities", async () => {
      const store = makeStore();
      const tight = { daily: 3, global: 2 };
      expect((await store.reserve("a", NOW, tight)).ok).toBe(true);
      expect((await store.reserve("b", NOW, tight)).ok).toBe(true);
      expect(await store.reserve("c", NOW, tight)).toEqual({
        ok: false,
        reason: "global",
        remaining: 3,
      });
    });

    test("a new UTC day starts every counter from zero", async () => {
      const store = makeStore();
      for (let i = 0; i < 3; i++) await store.reserve("k", NOW, limits);
      const tomorrow = new Date("2026-12-01T00:00:01Z");
      expect(await store.used("k", tomorrow)).toBe(0);
      expect((await store.reserve("k", tomorrow, limits)).ok).toBe(true);
    });

    test("counts submissions per day and per burst window", async () => {
      const store = makeStore();
      const start = new Date("2026-11-30T10:00:00Z");
      await store.recordSubmission("k", start, 60);
      expect(await store.recordSubmission("k", start, 60)).toEqual({ daily: 2, burst: 2 });
      const nextMinute = new Date("2026-11-30T10:01:00Z");
      expect(await store.recordSubmission("k", nextMinute, 60)).toEqual({ daily: 3, burst: 1 });
    });
  });
}
