import { nextUtcMidnight, utcDay, windowIndex } from "./time";

/**
 * Quota and abuse counters (plan §12–§18, D-8 to D-12).
 *
 * `QuotaStore` is the contract an Upstash Redis adapter must satisfy; every
 * method maps onto a single atomic Redis operation or Lua script. The
 * in-memory implementation below is a local stand-in: JavaScript runs each
 * method body without interleaving, which gives the same atomicity on one
 * process but shares nothing across serverless instances.
 */

export interface QuotaLimits {
  daily: number;
  global: number;
}

export interface Reservation {
  readonly key: string;
  readonly day: string;
}

export type ReserveResult =
  | { ok: true; reservation: Reservation; remaining: number }
  | { ok: false; reason: "quota" | "global"; remaining: number };

export interface QuotaStore {
  /** Count one validated submission toward the hidden daily ceiling and the burst window. */
  recordSubmission(
    key: string,
    now: Date,
    burstWindowSeconds: number,
  ): Promise<{ daily: number; burst: number }>;
  /** Atomically reserve one answer for the identity and one from the global pool. */
  reserve(key: string, now: Date, limits: QuotaLimits): Promise<ReserveResult>;
  /** Return an unused reservation. A no-op once committed or already refunded. */
  refund(reservation: Reservation): Promise<void>;
  /** Mark a reservation consumed: the first useful output was delivered. */
  commit(reservation: Reservation): Promise<void>;
  /** Answers this identity has used today. */
  used(key: string, now: Date): Promise<number>;
}

export const quotaKeys = {
  quota: (key: string, day: string) => `mille:quota:${key}:${day}`,
  global: (day: string) => `mille:global:${day}`,
  submissions: (key: string, day: string) => `mille:subs:${key}:${day}`,
  burst: (key: string, window: number) => `mille:burst:${key}:${window}`,
};

interface Entry {
  value: number;
  expiresAt: number;
}

interface MemoryReservation extends Reservation {
  state: "pending" | "committed" | "refunded";
}

const SWEEP_THRESHOLD = 10_000;

export class MemoryQuotaStore implements QuotaStore {
  readonly #entries = new Map<string, Entry>();

  #read(name: string, nowMs: number): number {
    const entry = this.#entries.get(name);
    if (!entry) return 0;
    if (entry.expiresAt <= nowMs) {
      this.#entries.delete(name);
      return 0;
    }
    return entry.value;
  }

  #add(name: string, delta: number, expiresAt: number, nowMs: number): number {
    const value = Math.max(0, this.#read(name, nowMs) + delta);
    this.#entries.set(name, { value, expiresAt });
    if (this.#entries.size > SWEEP_THRESHOLD) this.#sweep(nowMs);
    return value;
  }

  #sweep(nowMs: number): void {
    for (const [name, entry] of this.#entries) {
      if (entry.expiresAt <= nowMs) this.#entries.delete(name);
    }
  }

  async recordSubmission(key: string, now: Date, burstWindowSeconds: number) {
    const nowMs = now.getTime();
    const window = windowIndex(now, burstWindowSeconds);
    const daily = this.#add(
      quotaKeys.submissions(key, utcDay(now)),
      1,
      nextUtcMidnight(now).getTime(),
      nowMs,
    );
    const burst = this.#add(
      quotaKeys.burst(key, window),
      1,
      (window + 1) * burstWindowSeconds * 1000,
      nowMs,
    );
    return { daily, burst };
  }

  async reserve(key: string, now: Date, limits: QuotaLimits): Promise<ReserveResult> {
    const nowMs = now.getTime();
    const day = utcDay(now);
    const expiresAt = nextUtcMidnight(now).getTime();
    const used = this.#read(quotaKeys.quota(key, day), nowMs);
    if (used >= limits.daily) return { ok: false, reason: "quota", remaining: 0 };
    const global = this.#read(quotaKeys.global(day), nowMs);
    if (global >= limits.global) {
      return { ok: false, reason: "global", remaining: limits.daily - used };
    }
    this.#add(quotaKeys.quota(key, day), 1, expiresAt, nowMs);
    this.#add(quotaKeys.global(day), 1, expiresAt, nowMs);
    const reservation: MemoryReservation = { key, day, state: "pending" };
    return { ok: true, reservation, remaining: limits.daily - used - 1 };
  }

  async refund(reservation: Reservation): Promise<void> {
    const held = reservation as MemoryReservation;
    if (held.state !== "pending") return;
    held.state = "refunded";
    // Refund against the day the slot was taken from, even across midnight.
    // An expired entry is already treated as zero, so decrementing it is moot.
    for (const name of [quotaKeys.quota(held.key, held.day), quotaKeys.global(held.day)]) {
      const entry = this.#entries.get(name);
      if (entry) entry.value = Math.max(0, entry.value - 1);
    }
  }

  async commit(reservation: Reservation): Promise<void> {
    const held = reservation as MemoryReservation;
    if (held.state === "pending") held.state = "committed";
  }

  async used(key: string, now: Date): Promise<number> {
    return this.#read(quotaKeys.quota(key, utcDay(now)), now.getTime());
  }
}
