import { createHash } from "node:crypto";
import { PROMPT_VERSION } from "./prompt";
import type { AIProvider, GroundedRequest } from "./provider";

/**
 * Generation through Cloudflare AI Gateway (plan §41–§42), using its
 * OpenAI-compatible chat completions API. The model's key is stored in the
 * gateway (BYOK), so this application holds only the gateway token, and each
 * request opts out of gateway logging: questions and answers are never
 * retained (D-26). Deadlines are enforced by the caller (`ask.ts`).
 */

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface GatewayOptions {
  /** A chat completions URL, or a base ending in `/compat` or `/ai/v1`. */
  url: string;
  token: string;
  /** `{provider}/{model}`, e.g. `google-ai-studio/gemini-2.5-flash-lite` (D-23). */
  model: string;
  fetchImpl?: FetchLike;
  temperature?: number;
  maxTokens?: number;
}

/** Statuses worth one retry before any text exists (D-23). */
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

/** How long the gateway may serve a first-turn answer from cache (plan §43). */
export const GATEWAY_CACHE_TTL_SECONDS = 24 * 60 * 60;

/**
 * The gateway cache key for a first-turn question: the prompt version, the
 * model, and both messages, which carry the question and the retrieved facts.
 * A content, policy, or model change therefore never serves a stale answer.
 */
export function gatewayCacheKey(request: GroundedRequest, model: string): string {
  return createHash("sha256")
    .update(JSON.stringify([PROMPT_VERSION, model, request.messages.system, request.messages.user]))
    .digest("hex");
}

export function chatCompletionsUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

/** The `data` of each server-sent event, however the bytes are chunked. */
export async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        if (line === "") {
          if (data.length > 0) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line.startsWith("data: ") ? 6 : 5));
        }
        // Comments (":") and the event, id, and retry fields carry no text.
      }
      if (done) {
        if (data.length > 0) yield data.join("\n");
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

class GatewayHttpError extends Error {
  constructor(readonly status: number) {
    super(`AI Gateway request failed with HTTP ${status}`);
  }
}

/** The text in one streamed chunk; an error payload throws. */
function deltaText(data: string): string {
  const chunk = JSON.parse(data) as {
    error?: unknown;
    choices?: { delta?: { content?: unknown } }[];
  };
  if (chunk.error !== undefined) throw new Error("AI Gateway reported an error mid-stream");
  const content = chunk.choices?.[0]?.delta?.content;
  return typeof content === "string" ? content : "";
}

export class GatewayProvider implements AIProvider {
  readonly name = "ai-gateway";
  readonly #url: string;
  readonly #options: GatewayOptions;
  readonly #fetch: FetchLike;

  constructor(options: GatewayOptions) {
    this.#url = chatCompletionsUrl(options.url);
    this.#options = options;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  async #open(request: GroundedRequest, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    const init: RequestInit = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.#options.token}`,
        "cf-aig-authorization": `Bearer ${this.#options.token}`,
        "cf-aig-collect-log": "false",
        // First-turn questions opt into the gateway cache; follow-ups carry
        // conversation context and never use it (plan §43). A cached answer
        // still counts as one of the visitor's questions.
        ...(request.cacheable
          ? {
              "cf-aig-cache-key": gatewayCacheKey(request, this.#options.model),
              "cf-aig-cache-ttl": String(GATEWAY_CACHE_TTL_SECONDS),
            }
          : { "cf-aig-skip-cache": "true" }),
      },
      body: JSON.stringify({
        model: this.#options.model,
        stream: true,
        temperature: this.#options.temperature ?? 0.2,
        max_tokens: this.#options.maxTokens ?? 256,
        messages: [
          { role: "system", content: request.messages.system },
          { role: "user", content: request.messages.user },
        ],
      }),
      signal,
    };
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.#fetch(this.#url, init);
        if (response.ok && response.body) return response.body;
        await response.body?.cancel();
        throw new GatewayHttpError(response.status);
      } catch (error) {
        const retryable = !(error instanceof GatewayHttpError) || RETRYABLE.has(error.status);
        if (attempt > 0 || signal.aborted || !retryable) throw error;
      }
    }
  }

  async *generate(request: GroundedRequest, signal: AbortSignal): AsyncGenerator<string> {
    const body = await this.#open(request, signal);
    for await (const data of readSse(body)) {
      if (data === "[DONE]") return;
      const text = deltaText(data);
      if (text) yield text;
    }
  }
}
