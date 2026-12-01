import { describe, expect, test } from "bun:test";
import { LIMITS } from "../../lib/companion/config";
import type { CompanionEvent, CompanionStatus } from "../../lib/companion/stream";
import {
  ASK_URL,
  askCompanion,
  type ChatAction,
  type ChatState,
  chatReducer,
  initialChat,
  loadStatus,
  MAX_QUESTION_CHARS,
  moodFor,
  motionFor,
  outcomeEvent,
  pickSuggestions,
  readHistory,
  readNdjson,
  type Turn,
  writeHistory,
} from "./companion-client";

const encoder = new TextEncoder();

function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

const ndjson = (events: CompanionEvent[]) => events.map((e) => `${JSON.stringify(e)}\n`).join("");

const answerEvents: CompanionEvent[] = [
  { type: "start", remaining: 2 },
  { type: "delta", text: "Ada wrote " },
  { type: "delta", text: "the first algorithm." },
  {
    type: "done",
    status: "answer",
    remaining: 2,
    links: [{ label: "Engine", href: "/projects" }],
    contextToken: "v1.token",
  },
];

function streamResponse(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "application/x-ndjson; charset=utf-8" },
  });
}

function run(actions: ChatAction[], from: ChatState = initialChat): ChatState {
  return actions.reduce(chatReducer, from);
}

describe("readNdjson", () => {
  test("yields whole events however the bytes are split, even inside a character", async () => {
    const bytes = encoder.encode(ndjson([{ type: "delta", text: "café ☕" }, ...answerEvents]));
    const chunks = [bytes.slice(0, 7), bytes.slice(7, 24), bytes.slice(24, 25), bytes.slice(25)];
    const events: CompanionEvent[] = [];
    for await (const event of readNdjson(streamOf(chunks))) events.push(event);
    expect(events[0]).toEqual({ type: "delta", text: "café ☕" });
    expect(events).toHaveLength(5);
  });

  test("accepts a final line without a trailing newline", async () => {
    const events: CompanionEvent[] = [];
    for await (const event of readNdjson(streamOf(['{"type":"start","remaining":1}']))) {
      events.push(event);
    }
    expect(events).toEqual([{ type: "start", remaining: 1 }]);
  });
});

describe("chatReducer", () => {
  test("learns that the server holds a cookie once it streams a reply", () => {
    const fresh = run([
      {
        type: "status",
        available: true,
        remaining: 3,
        limit: 3,
        challengeSiteKey: null,
        identified: false,
      },
    ]);
    expect(fresh.identified).toBe(false);
    const started = run(
      [
        { type: "ask", question: "q" },
        { type: "event", event: { type: "start", remaining: 2 } },
      ],
      fresh,
    );
    expect(started.identified).toBe(true);
    const refused = run(
      [
        { type: "ask", question: "q" },
        {
          type: "event",
          event: { type: "done", status: "off_topic", remaining: 3, links: [] },
        },
      ],
      fresh,
    );
    expect(refused.identified).toBe(true);
    // A failure before any stream proves nothing about the cookie.
    const failed = run(
      [
        { type: "ask", question: "q" },
        { type: "failed", code: "TEMPORARILY_UNAVAILABLE", message: "m" },
      ],
      fresh,
    );
    expect(failed.identified).toBe(false);
  });

  test("builds a turn from start, deltas, and done", () => {
    const state = run([
      { type: "ask", question: "What did she build?" },
      ...answerEvents.map((event) => ({ type: "event", event }) as ChatAction),
    ]);
    expect(state.phase).toBe("idle");
    expect(state.remaining).toBe(2);
    expect(state.contextToken).toBe("v1.token");
    expect(state.turns).toEqual([
      {
        question: "What did she build?",
        answer: "Ada wrote the first algorithm.",
        status: "answer",
        code: undefined,
        message: undefined,
        links: [{ label: "Engine", href: "/projects" }],
      },
    ]);
  });

  test("keeps the follow-up token through answers that carry none", () => {
    const answered = run([
      { type: "ask", question: "q" },
      ...answerEvents.map((event) => ({ type: "event", event }) as ChatAction),
    ]);
    const after = run(
      [
        { type: "ask", question: "Explain quantum mechanics." },
        {
          type: "event",
          event: {
            type: "done",
            status: "off_topic",
            remaining: 2,
            links: [],
            code: "OFF_TOPIC",
            message: "I only know about the portfolio.",
          },
        },
      ],
      answered,
    );
    expect(after.contextToken).toBe("v1.token");
    expect(after.turns[1]).toMatchObject({
      status: "off_topic",
      message: "I only know about the portfolio.",
    });
  });

  test("a failure closes the pending turn", () => {
    const state = run([
      { type: "ask", question: "q" },
      { type: "failed", code: "TEMPORARILY_UNAVAILABLE", message: "Resting." },
    ]);
    expect(state.phase).toBe("idle");
    expect(state.turns[0]).toMatchObject({ status: "error", message: "Resting." });
  });

  test("a retry reopens the challenged turn instead of adding one", () => {
    const challenged = run([
      { type: "ask", question: "q" },
      {
        type: "event",
        event: {
          type: "done",
          status: "challenge_required",
          remaining: 3,
          links: [],
          code: "CHALLENGE_REQUIRED",
          message: "Quick check before I answer.",
        },
      },
    ]);
    const retried = chatReducer(challenged, { type: "retry" });
    expect(retried.phase).toBe("sending");
    expect(retried.turns).toEqual([{ question: "q", answer: "", status: null, links: [] }]);
  });
});

describe("moodFor", () => {
  test("follows the conversation (plan §6.1)", () => {
    const asked = run([{ type: "ask", question: "q" }]);
    expect(moodFor(initialChat)).toBe("idle");
    expect(moodFor(asked)).toBe("thinking");
    expect(moodFor(run([{ type: "event", event: { type: "start", remaining: 2 } }], asked))).toBe(
      "talking",
    );
    const done = (status: CompanionStatus) =>
      moodFor(
        run([{ type: "event", event: { type: "done", status, remaining: 0, links: [] } }], asked),
      );
    expect(done("answer")).toBe("happy");
    expect(done("off_topic")).toBe("confused");
    expect(done("portfolio_unknown")).toBe("puzzled");
    expect(done("error")).toBe("sorry");
    expect(done("challenge_required")).toBe("idle");
    expect(done("quota_reached")).toBe("sleepy");
    const failed = run([{ type: "failed", code: "PROVIDER_ERROR", message: "m" }], asked);
    expect(moodFor(failed)).toBe("sorry");
    expect(moodFor({ ...initialChat, remaining: 0 })).toBe("sleepy");
    expect(moodFor({ ...initialChat, available: false })).toBe("sleepy");
  });
});

describe("pickSuggestions", () => {
  const all = ["a", "b", "c", "d", "e"];

  test("shows three at a time, rotating by day through all of them", () => {
    expect(pickSuggestions(all, 0)).toEqual(["a", "b", "c"]);
    expect(pickSuggestions(all, 3)).toEqual(["d", "e", "a"]);
    expect(pickSuggestions(all, 5)).toEqual(["a", "b", "c"]);
    const seen = new Set([0, 1, 2, 3, 4].flatMap((day) => pickSuggestions(all, day)));
    expect([...seen].sort()).toEqual(all);
  });

  test("keeps a short list as it is", () => {
    expect(pickSuggestions(["a", "b"], 7)).toEqual(["a", "b"]);
    expect(pickSuggestions([], 7)).toEqual([]);
  });
});

describe("outcomeEvent", () => {
  const done = (status: CompanionStatus, code?: "PROVIDER_TIMEOUT"): ChatAction => ({
    type: "event",
    event: { type: "done", status, remaining: 2, links: [], code },
  });

  test("names each settled question with plan §51's events", () => {
    expect(outcomeEvent(done("answer"))).toEqual({ name: "answer_success" });
    expect(outcomeEvent(done("off_topic"))).toEqual({ name: "off_topic" });
    expect(outcomeEvent(done("portfolio_unknown"))).toEqual({ name: "portfolio_unknown" });
    expect(outcomeEvent(done("quota_reached"))).toEqual({ name: "quota_reached" });
    expect(outcomeEvent(done("challenge_required"))).toEqual({ name: "challenge_required" });
    expect(outcomeEvent(done("error", "PROVIDER_TIMEOUT"))).toEqual({
      name: "api_error",
      code: "PROVIDER_TIMEOUT",
    });
    expect(outcomeEvent({ type: "failed", code: "TEMPORARILY_UNAVAILABLE", message: "m" })).toEqual(
      { name: "api_error", code: "TEMPORARILY_UNAVAILABLE" },
    );
  });

  test("ignores everything before the outcome", () => {
    expect(outcomeEvent({ type: "ask", question: "q" })).toBeNull();
    expect(outcomeEvent({ type: "event", event: { type: "start", remaining: 2 } })).toBeNull();
    expect(outcomeEvent({ type: "event", event: { type: "delta", text: "t" } })).toBeNull();
  });
});

describe("motionFor", () => {
  test("calms the cat as the visitor engages (plan §7)", () => {
    const asked = run([{ type: "ask", question: "q" }]);
    const answeredState = run(
      [
        {
          type: "event",
          event: { type: "done", status: "answer", remaining: 2, links: [] },
        },
      ],
      asked,
    );
    expect(motionFor(initialChat)).toBe(0.5);
    expect(motionFor(asked)).toBe(0.3);
    expect(motionFor(answeredState)).toBe(0.15);
  });
});

describe("today's history", () => {
  function memoryStorage(initial?: string) {
    const items = new Map<string, string>(initial ? [["mille.history.v1", initial]] : []);
    return {
      items,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    };
  }
  const turn: Turn = {
    question: "What did she build?",
    answer: "Engines.",
    status: "answer",
    links: [{ label: "Projects", href: "/projects" }],
  };

  test("is written for completed turns and read back on the same UTC day", () => {
    const storage = memoryStorage();
    const pending: Turn = { question: "and?", answer: "", status: null, links: [] };
    writeHistory(storage, "2026-11-30", {
      ...initialChat,
      turns: [turn, pending],
      contextToken: "v1.t",
    });
    expect(readHistory(storage, "2026-11-30")).toEqual({
      turns: [{ ...turn, message: undefined }],
      contextToken: "v1.t",
    });
  });

  test("is cleared once the UTC day has changed", () => {
    const storage = memoryStorage(JSON.stringify({ date: "2026-11-29", turns: [turn] }));
    expect(readHistory(storage, "2026-11-30")).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  test("drops anything malformed, including untrusted links", () => {
    const tampered = JSON.stringify({
      date: "2026-11-30",
      turns: [
        {
          ...turn,
          links: [
            { label: "x", href: "javascript:alert(1)" },
            { label: "y", href: "//evil.example/" },
            { label: "z", href: "/\\evil.example/" },
            turn.links[0],
          ],
        },
        { question: 1, answer: "", status: "answer", links: [] },
        { question: "q", answer: "", status: "made-up", links: [] },
      ],
    });
    expect(readHistory(memoryStorage(tampered), "2026-11-30")?.turns).toEqual([
      { ...turn, message: undefined },
    ]);
    expect(readHistory(memoryStorage("{not json"), "2026-11-30")).toBeNull();
  });

  test("a refusing storage never breaks the conversation", () => {
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readHistory(refusing, "2026-11-30")).toBeNull();
    expect(() =>
      writeHistory(refusing, "2026-11-30", { ...initialChat, turns: [turn] }),
    ).not.toThrow();
  });
});

describe("loadStatus", () => {
  test("reads the allowance, and treats a missing API as unavailable", async () => {
    const ok = async () =>
      Response.json({ enabled: true, available: true, limit: 3, remaining: 2, identified: true });
    expect(await loadStatus(ok)).toEqual({
      type: "status",
      available: true,
      remaining: 2,
      limit: 3,
      challengeSiteKey: null,
      identified: true,
    });
    const challenging = async () =>
      Response.json({ available: true, limit: 3, remaining: 3, challengeSiteKey: "site-key" });
    expect(await loadStatus(challenging)).toMatchObject({
      challengeSiteKey: "site-key",
      // Only an explicit false asks the browser for a visitor id.
      identified: true,
    });
    const fresh = async () =>
      Response.json({ available: true, limit: 3, remaining: 3, identified: false });
    expect(await loadStatus(fresh)).toMatchObject({ identified: false });
    expect(await loadStatus(async () => new Response("Not found", { status: 404 }))).toEqual({
      type: "unavailable",
    });
    expect(await loadStatus(() => Promise.reject(new Error("offline")))).toEqual({
      type: "unavailable",
    });
  });
});

describe("askCompanion", () => {
  const options = (fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) => ({
    signal: new AbortController().signal,
    unavailableMessage: "Resting.",
    fetchImpl,
  });

  test("posts the question and token, then dispatches every streamed event", async () => {
    const requests: { url: string; body: unknown }[] = [];
    const actions: ChatAction[] = [];
    await askCompanion(
      "Tell me more",
      "v1.token",
      (action) => actions.push(action),
      options(async (url, init) => {
        requests.push({ url, body: JSON.parse(String(init?.body)) });
        return streamResponse(ndjson(answerEvents));
      }),
    );
    expect(requests).toEqual([
      { url: ASK_URL, body: { question: "Tell me more", contextToken: "v1.token" } },
    ]);
    expect(actions.map((a) => (a.type === "event" ? a.event.type : a.type))).toEqual([
      "start",
      "delta",
      "delta",
      "done",
    ]);
  });

  test("asks again without an expired follow-up token", async () => {
    const bodies: unknown[] = [];
    const actions: ChatAction[] = [];
    await askCompanion(
      "Tell me more",
      "v1.stale",
      (action) => actions.push(action),
      options(async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies.length === 1
          ? Response.json({ status: "error", code: "INVALID_REQUEST" }, { status: 400 })
          : streamResponse(ndjson(answerEvents));
      }),
    );
    expect(bodies).toEqual([
      { question: "Tell me more", contextToken: "v1.stale" },
      { question: "Tell me more" },
    ]);
    expect(actions.at(-1)).toMatchObject({ type: "event", event: { type: "done" } });
  });

  test("sends a Turnstile token with the question when answering a challenge", async () => {
    let body: unknown;
    await askCompanion("q", null, () => {}, {
      ...options(async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return streamResponse(ndjson(answerEvents));
      }),
      turnstileToken: "token-1",
    });
    expect(body).toEqual({ question: "q", turnstileToken: "token-1" });
  });

  test("sends FingerprintJS's id while the browser has no cookie (plan §13)", async () => {
    let body: unknown;
    await askCompanion("q", null, () => {}, {
      ...options(async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return streamResponse(ndjson(answerEvents));
      }),
      visitorId: "8f14e45fceea167a5a36dedd4bea2543",
    });
    expect(body).toEqual({ question: "q", visitorId: "8f14e45fceea167a5a36dedd4bea2543" });
  });

  test("surfaces the server's copy for refusals, and a generic line otherwise", async () => {
    const refused: ChatAction[] = [];
    await askCompanion(
      "q",
      null,
      (action) => refused.push(action),
      options(async () =>
        Response.json(
          { status: "error", code: "TEMPORARILY_UNAVAILABLE", message: "Server says rest." },
          { status: 503 },
        ),
      ),
    );
    expect(refused).toEqual([
      { type: "failed", code: "TEMPORARILY_UNAVAILABLE", message: "Server says rest." },
    ]);

    const offline: ChatAction[] = [];
    await askCompanion(
      "q",
      null,
      (action) => offline.push(action),
      options(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    expect(offline).toEqual([
      { type: "failed", code: "TEMPORARILY_UNAVAILABLE", message: "Resting." },
    ]);
  });

  test("a stream that ends without done is a failure", async () => {
    const actions: ChatAction[] = [];
    await askCompanion(
      "q",
      null,
      (action) => actions.push(action),
      options(async () => streamResponse(ndjson(answerEvents.slice(0, 2)))),
    );
    expect(actions.at(-1)).toEqual({ type: "failed", code: "PROVIDER_ERROR", message: "Resting." });
  });

  test("dispatches nothing once aborted", async () => {
    const controller = new AbortController();
    const actions: ChatAction[] = [];
    await askCompanion("q", null, (action) => actions.push(action), {
      signal: controller.signal,
      unavailableMessage: "Resting.",
      fetchImpl: async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
    });
    expect(actions).toEqual([]);
  });
});

test("the client's question limit matches the server's", () => {
  expect(MAX_QUESTION_CHARS).toBe(LIMITS.maxQuestionChars);
});
