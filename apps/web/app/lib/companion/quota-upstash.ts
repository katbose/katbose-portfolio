import {
  type QuotaLimits,
  type QuotaStore,
  quotaKeys,
  type Reservation,
  type ReserveResult,
} from "./quota";
import { nextUtcMidnight, utcDay, windowIndex } from "./time";

/**
 * `QuotaStore` on Upstash Redis over its REST API (plan §14–§16): one `EVAL`
 * per operation, so every check-and-count is a single atomic round trip that
 * holds across serverless instances. Keys expire at the next 00:00 UTC (D-8).
 *
 * Any HTTP or Redis error throws; the handler then fails closed with
 * `TEMPORARILY_UNAVAILABLE` (D-27), never "unlimited".
 */

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const UPSTASH_SCRIPTS = {
  /** KEYS: submissions, burst. ARGV: their EXPIREAT times. Returns {daily, burst}. */
  record: [
    "local d = redis.call('INCR', KEYS[1])",
    "if d == 1 then redis.call('EXPIREAT', KEYS[1], ARGV[1]) end",
    "local b = redis.call('INCR', KEYS[2])",
    "if b == 1 then redis.call('EXPIREAT', KEYS[2], ARGV[2]) end",
    "return {d, b}",
  ].join("\n"),
  /**
   * KEYS: identity quota, global. ARGV: daily limit, global limit, EXPIREAT.
   * Returns {1, used} when reserved, {0, used} over quota, {-1, used} over the
   * global ceiling; `used` counts this identity's answers after the call.
   */
  reserve: [
    "local used = tonumber(redis.call('GET', KEYS[1]) or '0')",
    "if used >= tonumber(ARGV[1]) then return {0, used} end",
    "local global = tonumber(redis.call('GET', KEYS[2]) or '0')",
    "if global >= tonumber(ARGV[2]) then return {-1, used} end",
    "redis.call('INCR', KEYS[1])",
    "redis.call('EXPIREAT', KEYS[1], ARGV[3])",
    "redis.call('INCR', KEYS[2])",
    "redis.call('EXPIREAT', KEYS[2], ARGV[3])",
    "return {1, used + 1}",
  ].join("\n"),
  /** KEYS: identity quota, global. Decrements each that is above zero. */
  refund: [
    "for i = 1, #KEYS do",
    "  if tonumber(redis.call('GET', KEYS[i]) or '0') > 0 then redis.call('DECR', KEYS[i]) end",
    "end",
    "return 1",
  ].join("\n"),
} as const;

interface UpstashReservation extends Reservation {
  state: "pending" | "committed" | "refunded";
}

const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

export class UpstashQuotaStore implements QuotaStore {
  readonly #url: string;
  readonly #token: string;
  readonly #fetch: FetchLike;
  readonly #timeoutMs: number;

  constructor(options: { url: string; token: string; fetchImpl?: FetchLike; timeoutMs?: number }) {
    this.#url = options.url.replace(/\/+$/, "");
    this.#token = options.token;
    this.#fetch = options.fetchImpl ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 1500;
  }

  async #command(command: (string | number)[]): Promise<unknown> {
    const response = await this.#fetch(this.#url, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.#token}`, "Content-Type": "application/json" },
      body: JSON.stringify(command.map(String)),
      signal: AbortSignal.timeout(this.#timeoutMs),
    });
    const body = (await response.json().catch(() => null)) as {
      result?: unknown;
      error?: unknown;
    } | null;
    // The status only: Redis error text never reaches logs or visitors.
    if (!response.ok || body === null || body.error !== undefined) {
      throw new Error(`Upstash request failed with HTTP ${response.status}`);
    }
    return body.result;
  }

  async #eval(script: string, keys: string[], args: (string | number)[]): Promise<number[]> {
    const result = await this.#command(["EVAL", script, keys.length, ...keys, ...args]);
    if (!Array.isArray(result) || !result.every((value) => typeof value === "number")) {
      throw new Error("Upstash returned an unexpected script result");
    }
    return result;
  }

  async recordSubmission(key: string, now: Date, burstWindowSeconds: number) {
    const window = windowIndex(now, burstWindowSeconds);
    const [daily = 0, burst = 0] = await this.#eval(
      UPSTASH_SCRIPTS.record,
      [quotaKeys.submissions(key, utcDay(now)), quotaKeys.burst(key, window)],
      [seconds(nextUtcMidnight(now)), (window + 1) * burstWindowSeconds],
    );
    return { daily, burst };
  }

  async reserve(key: string, now: Date, limits: QuotaLimits): Promise<ReserveResult> {
    const day = utcDay(now);
    const [outcome, used = 0] = await this.#eval(
      UPSTASH_SCRIPTS.reserve,
      [quotaKeys.quota(key, day), quotaKeys.global(day)],
      [limits.daily, limits.global, seconds(nextUtcMidnight(now))],
    );
    if (outcome === 1) {
      const reservation: UpstashReservation = { key, day, state: "pending" };
      return { ok: true, reservation, remaining: Math.max(0, limits.daily - used) };
    }
    return outcome === 0
      ? { ok: false, reason: "quota", remaining: 0 }
      : { ok: false, reason: "global", remaining: Math.max(0, limits.daily - used) };
  }

  async refund(reservation: Reservation): Promise<void> {
    const held = reservation as UpstashReservation;
    if (held.state !== "pending") return;
    held.state = "refunded";
    // Against the day the slot was taken from; expired keys make this a no-op.
    await this.#eval(
      UPSTASH_SCRIPTS.refund,
      [quotaKeys.quota(held.key, held.day), quotaKeys.global(held.day)],
      [],
    );
  }

  async commit(reservation: Reservation): Promise<void> {
    const held = reservation as UpstashReservation;
    if (held.state === "pending") held.state = "committed";
  }

  async used(key: string, now: Date): Promise<number> {
    const value = await this.#command(["GET", quotaKeys.quota(key, utcDay(now))]);
    const used = Number(value ?? 0);
    return Number.isFinite(used) ? used : 0;
  }
}
