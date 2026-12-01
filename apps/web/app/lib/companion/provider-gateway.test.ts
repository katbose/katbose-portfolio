import { describe, expect, test } from "bun:test";
import type { GroundedRequest } from "./provider";
import {
  chatCompletionsUrl,
  GATEWAY_CACHE_TTL_SECONDS,
  GatewayProvider,
  gatewayCacheKey,
  readSse,
} from "./provider-gateway";

const encoder = new TextEncoder();

function bodyOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const chunk = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

const request: GroundedRequest = {
  messages: { system: "SYSTEM POLICY…", user: "REFERENCE PORTFOLIO FACTS…" },
  question: "What has she built?",
  facts: [],
  ownerShortName: "Lovelace",
  cacheable: true,
};

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const piece of stream) out.push(piece);
  return out;
}

function sse(chunks: string[], status = 200) {
  return new Response(bodyOf(chunks), {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("readSse", () => {
  test("yields each event's data across chunk and CRLF boundaries, skipping comments", async () => {
    const events = await collect(
      readSse(
        bodyOf([
          ": keep-alive\r\n\r\nda",
          "ta: one\r",
          "\n\r\ndata: two\ndata: lines\n\n",
          "data: last",
        ]),
      ),
    );
    expect(events).toEqual(["one", "two\nlines", "last"]);
  });
});

describe("chatCompletionsUrl", () => {
  test("accepts the full URL or a compat/REST base", () => {
    const full = "https://gateway.ai.cloudflare.com/v1/acct/gw/compat/chat/completions";
    expect(chatCompletionsUrl(full)).toBe(full);
    expect(chatCompletionsUrl("https://gateway.ai.cloudflare.com/v1/acct/gw/compat/")).toBe(full);
    expect(chatCompletionsUrl("https://api.cloudflare.com/client/v4/accounts/acct/ai/v1")).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acct/ai/v1/chat/completions",
    );
  });
});

describe("GatewayProvider", () => {
  test("streams the model's deltas from one authenticated, unlogged request", async () => {
    const seen: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const provider = new GatewayProvider({
      url: "https://gateway.ai.cloudflare.com/v1/acct/gw/compat",
      token: "cf-token",
      model: "google-ai-studio/gemini-2.5-flash-lite",
      fetchImpl: async (url, init) => {
        seen.push({
          url,
          headers: new Headers(init.headers),
          body: JSON.parse(String(init.body)),
        });
        return sse([
          chunk("Ada "),
          chunk("built "),
          chunk("engines."),
          "data: [DONE]\n\n",
          chunk("x"),
        ]);
      },
    });

    expect(await collect(provider.generate(request, new AbortController().signal))).toEqual([
      "Ada ",
      "built ",
      "engines.",
    ]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe(
      "https://gateway.ai.cloudflare.com/v1/acct/gw/compat/chat/completions",
    );
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer cf-token");
    expect(seen[0]?.headers.get("cf-aig-authorization")).toBe("Bearer cf-token");
    expect(seen[0]?.headers.get("cf-aig-collect-log")).toBe("false");
    expect(seen[0]?.body).toEqual({
      model: "google-ai-studio/gemini-2.5-flash-lite",
      stream: true,
      temperature: 0.2,
      max_tokens: 256,
      messages: [
        { role: "system", content: "SYSTEM POLICY…" },
        { role: "user", content: "REFERENCE PORTFOLIO FACTS…" },
      ],
    });
  });

  test("caches first-turn questions by their whole prompt, and never follow-ups", async () => {
    const headersFor = async (grounded: GroundedRequest) => {
      let headers = new Headers();
      const provider = new GatewayProvider({
        url: "https://gw.example/compat",
        token: "t",
        model: "m",
        fetchImpl: async (_url, init) => {
          headers = new Headers(init.headers);
          return sse(["data: [DONE]\n\n"]);
        },
      });
      await collect(provider.generate(grounded, new AbortController().signal));
      return headers;
    };

    const first = await headersFor(request);
    expect(first.get("cf-aig-cache-key")).toBe(gatewayCacheKey(request, "m"));
    expect(first.get("cf-aig-cache-ttl")).toBe(String(GATEWAY_CACHE_TTL_SECONDS));
    expect(first.get("cf-aig-skip-cache")).toBeNull();
    const another = { ...request, messages: { ...request.messages, user: "another question" } };
    expect(gatewayCacheKey(another, "m")).not.toBe(gatewayCacheKey(request, "m"));
    expect(gatewayCacheKey(request, "other-model")).not.toBe(gatewayCacheKey(request, "m"));

    const followUp = await headersFor({ ...request, cacheable: false });
    expect(followUp.get("cf-aig-skip-cache")).toBe("true");
    expect(followUp.get("cf-aig-cache-key")).toBeNull();
  });

  test("retries once, before any text, on a transient failure", async () => {
    let calls = 0;
    const provider = new GatewayProvider({
      url: "https://gw.example/compat",
      token: "t",
      model: "m",
      fetchImpl: async () => {
        calls++;
        if (calls === 1) throw new TypeError("connection reset");
        if (calls === 2) return sse([chunk("ok")]);
        throw new Error("unexpected third call");
      },
    });
    expect(await collect(provider.generate(request, new AbortController().signal))).toEqual(["ok"]);
    expect(calls).toBe(2);
  });

  test("gives up after the retry, and never retries a refusal or an abort", async () => {
    const counting = (respond: () => Promise<Response>) => {
      let calls = 0;
      const provider = new GatewayProvider({
        url: "https://gw.example/compat",
        token: "t",
        model: "m",
        fetchImpl: () => {
          calls++;
          return respond();
        },
      });
      return { provider, calls: () => calls };
    };

    const down = counting(async () => new Response("busy", { status: 503 }));
    await expect(
      collect(down.provider.generate(request, new AbortController().signal)),
    ).rejects.toThrow("HTTP 503");
    expect(down.calls()).toBe(2);

    const refused = counting(async () => new Response("bad key", { status: 401 }));
    await expect(
      collect(refused.provider.generate(request, new AbortController().signal)),
    ).rejects.toThrow("HTTP 401");
    expect(refused.calls()).toBe(1);

    const controller = new AbortController();
    const aborted = counting(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    await expect(collect(aborted.provider.generate(request, controller.signal))).rejects.toThrow();
    expect(aborted.calls()).toBe(1);
  });

  test("an error reported mid-stream ends the answer with a failure", async () => {
    const provider = new GatewayProvider({
      url: "https://gw.example/compat",
      token: "t",
      model: "m",
      fetchImpl: async () =>
        sse([chunk("Ada "), `data: ${JSON.stringify({ error: { message: "quota" } })}\n\n`]),
    });
    const pieces: string[] = [];
    await expect(
      (async () => {
        for await (const piece of provider.generate(request, new AbortController().signal)) {
          pieces.push(piece);
        }
      })(),
    ).rejects.toThrow("mid-stream");
    expect(pieces).toEqual(["Ada "]);
  });
});
