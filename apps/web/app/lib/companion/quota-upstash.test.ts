import { describe, expect, test } from "bun:test";
import { quotaStoreContract } from "./quota.contract";
import { UPSTASH_SCRIPTS, UpstashQuotaStore } from "./quota-upstash";

const URL = "https://example-cat-12345.upstash.io";
const TOKEN = "test-token";

interface Call {
  url: string;
  authorization: string | null;
  command: string[];
}

/**
 * An in-memory stand-in for the Upstash REST endpoint. Each script is mirrored
 * line for line from its Lua, so this checks the adapter's commands and result
 * handling; the Lua itself runs only against a real database.
 */
function fakeUpstash(respond?: (command: string[]) => Response | undefined) {
  const values = new Map<string, number>();
  const expiries = new Map<string, number>();
  const calls: Call[] = [];
  const get = (key: string) => values.get(key) ?? 0;
  const incr = (key: string) => {
    values.set(key, get(key) + 1);
    return get(key);
  };

  const scripts: Record<string, (keys: string[], args: string[]) => number[]> = {
    [UPSTASH_SCRIPTS.record]: ([subs = "", burst = ""], [subsAt = "", burstAt = ""]) => {
      const d = incr(subs);
      if (d === 1) expiries.set(subs, Number(subsAt));
      const b = incr(burst);
      if (b === 1) expiries.set(burst, Number(burstAt));
      return [d, b];
    },
    [UPSTASH_SCRIPTS.reserve]: ([quota = "", global = ""], [daily = "", ceiling = "", at = ""]) => {
      const used = get(quota);
      if (used >= Number(daily)) return [0, used];
      if (get(global) >= Number(ceiling)) return [-1, used];
      incr(quota);
      expiries.set(quota, Number(at));
      incr(global);
      expiries.set(global, Number(at));
      return [1, used + 1];
    },
    [UPSTASH_SCRIPTS.refund]: (keys) => {
      for (const key of keys) if (get(key) > 0) values.set(key, get(key) - 1);
      return [1];
    },
  };

  const fetchImpl = async (url: string, init: RequestInit) => {
    const command = JSON.parse(String(init.body)) as string[];
    calls.push({
      url,
      authorization: new Headers(init.headers).get("authorization"),
      command,
    });
    const override = respond?.(command);
    if (override) return override;
    const [name, ...rest] = command;
    if (name === "GET") {
      const value = values.get(rest[0] ?? "");
      return Response.json({ result: value === undefined ? null : String(value) });
    }
    const [script = "", count = "0", ...params] = rest;
    const run = scripts[script];
    if (name !== "EVAL" || !run) return Response.json({ error: "ERR unknown" }, { status: 400 });
    const keys = params.slice(0, Number(count));
    return Response.json({ result: run(keys, params.slice(keys.length)) });
  };

  return { fetchImpl, calls, expiries };
}

quotaStoreContract(
  "UpstashQuotaStore",
  () => new UpstashQuotaStore({ url: URL, token: TOKEN, fetchImpl: fakeUpstash().fetchImpl }),
);

describe("UpstashQuotaStore", () => {
  const NOW = new Date("2026-11-30T12:00:00Z");
  const MIDNIGHT = Date.UTC(2026, 11, 1) / 1000;

  test("sends each operation as one authenticated EVAL whose day keys expire at 00:00 UTC", async () => {
    const upstash = fakeUpstash();
    const store = new UpstashQuotaStore({
      url: `${URL}/`,
      token: TOKEN,
      fetchImpl: upstash.fetchImpl,
    });
    await store.recordSubmission("k", NOW, 60);
    await store.reserve("k", NOW, { daily: 3, global: 300 });

    expect(upstash.calls).toHaveLength(2);
    for (const call of upstash.calls) {
      expect(call.url).toBe(URL);
      expect(call.authorization).toBe(`Bearer ${TOKEN}`);
      expect(call.command[0]).toBe("EVAL");
    }
    expect(upstash.calls[1]?.command.slice(2)).toEqual([
      "2",
      "mille:quota:k:2026-11-30",
      "mille:global:2026-11-30",
      "3",
      "300",
      String(MIDNIGHT),
    ]);
    expect(upstash.expiries.get("mille:subs:k:2026-11-30")).toBe(MIDNIGHT);
    expect(upstash.expiries.get("mille:global:2026-11-30")).toBe(MIDNIGHT);
  });

  test("fails loudly, without echoing Redis's message, so the API can fail closed", async () => {
    const denied = fakeUpstash(() =>
      Response.json({ error: "WRONGPASS invalid password" }, { status: 401 }),
    );
    const store = new UpstashQuotaStore({ url: URL, token: "wrong", fetchImpl: denied.fetchImpl });
    const failure = store.reserve("k", NOW, { daily: 3, global: 300 });
    await expect(failure).rejects.toThrow("Upstash request failed with HTTP 401");
    await expect(failure).rejects.not.toThrow("WRONGPASS");

    const garbled = fakeUpstash(() => Response.json({ result: "OK" }));
    const odd = new UpstashQuotaStore({ url: URL, token: TOKEN, fetchImpl: garbled.fetchImpl });
    await expect(odd.recordSubmission("k", NOW, 60)).rejects.toThrow("unexpected script result");
  });
});
