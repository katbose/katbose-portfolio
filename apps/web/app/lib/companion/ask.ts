import { LIMITS } from "./config";
import { type ContextPayload, signContext, verifyContext } from "./context-token";
import { companionCopy, messageFor } from "./copy";
import type { CompanionDeps } from "./deps";
import { trustedLinks } from "./grounding";
import {
  isJsonRequest,
  isSameOrigin,
  isSecureRequest,
  jsonError,
  notFound,
  readBodyLimited,
  readCookie,
} from "./http";
import { identityCookieName, resolveIdentity } from "./identity";
import { judgeEvidence, planRetrieval } from "./pipeline";
import { buildGroundedMessages } from "./prompt";
import type { Reservation } from "./quota";
import type { SearchResponse } from "./rag-client";
import { AskRequestSchema } from "./schemas";
import { classifyQuestion } from "./scope";
import {
  type CompanionErrorCode,
  type CompanionEvent,
  type CompanionStatus,
  encodeEvent,
  NDJSON_CONTENT_TYPE,
  serializeEvent,
} from "./stream";
import { utcDay } from "./time";

/**
 * `POST /api/companion/ask` (plan §73.8; docs/mille/api-contract.md).
 *
 * The order is the contract: cheap checks first, quota reserved only for
 * questions that might be answered, and the reservation committed only when
 * the first useful text reaches the visitor.
 */

class TimeoutError extends Error {}
class ProviderTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), Math.max(0, ms));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Provider output with a first-token deadline and an overall deadline. */
async function* guarded(
  source: AsyncIterable<string>,
  controller: AbortController,
  limits: { firstTokenMs: number; totalMs: number },
): AsyncGenerator<string> {
  const iterator = source[Symbol.asyncIterator]();
  const deadline = Date.now() + limits.totalMs;
  let waitingForFirst = true;
  for (;;) {
    const remainingMs = deadline - Date.now();
    const budget = waitingForFirst ? Math.min(limits.firstTokenMs, remainingMs) : remainingMs;
    let next: IteratorResult<string>;
    try {
      next = await withTimeout(iterator.next(), budget);
    } catch (error) {
      if (!(error instanceof TimeoutError)) throw error;
      controller.abort();
      // Not awaited: a stuck provider must not hold the response open.
      void iterator.return?.();
      throw new ProviderTimeoutError();
    }
    if (next.done) return;
    if (next.value) waitingForFirst = false;
    yield next.value;
  }
}

interface Refusal {
  status: "portfolio_unknown" | "off_topic";
  code: CompanionErrorCode;
  /** The copy, normalized by `comparable`. */
  text: string;
}

/** Case, curly quotes, and spacing aside, so a model's rendering still matches. */
function comparable(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * The refusal `text` is, or could still become. The grounded prompt tells the
 * model to answer with this exact copy when its facts do not cover a question
 * (prompt.ts, rules 2 and 3), so such a reply is a refusal, not an answer: it
 * is held back while it could be one and refunded when it is (D-37).
 */
function refusalFor(text: string, refusals: readonly Refusal[]): Refusal | null {
  const candidate = comparable(text);
  if (!candidate) return null;
  return refusals.find((refusal) => refusal.text.startsWith(candidate)) ?? null;
}

export async function handleAsk(request: Request, deps: CompanionDeps): Promise<Response> {
  const { config } = deps;
  if (!config.enabled) return notFound();

  const copy = companionCopy(deps.owner.shortName);
  const invalid = (status: number, headers?: Record<string, string>) =>
    jsonError(status, "INVALID_REQUEST", copy.invalidRequest, headers);

  if (request.method !== "POST") return invalid(405, { Allow: "POST" });
  if (!isSameOrigin(request)) return invalid(403);
  if (!isJsonRequest(request)) return invalid(415);
  const text = await readBodyLimited(request, LIMITS.maxBodyBytes);
  if (text === null) return invalid(413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid(400);
  }
  const parsed = AskRequestSchema.safeParse(body);
  if (!parsed.success) return invalid(400);
  if (!deps.available) {
    return jsonError(503, "TEMPORARILY_UNAVAILABLE", copy.unavailable);
  }

  const startedAt = Date.now();
  const now = deps.now();
  const requestId = deps.requestId();
  const secure = isSecureRequest(request);
  const { question, contextToken, visitorId, turnstileToken } = parsed.data;
  const identity = resolveIdentity({
    cookieValue: readCookie(request, identityCookieName(secure)),
    visitorId: visitorId ?? null,
    secrets: config.secrets,
    now,
    secure,
  });

  let context: ContextPayload | null = null;
  if (contextToken) {
    context = verifyContext(contextToken, config.secrets, {
      day: utcDay(now),
      keyPrefix: identity.key.slice(0, 16),
    });
    if (!context) return invalid(400);
  }

  const headers = new Headers({
    "Content-Type": NDJSON_CONTENT_TYPE,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Request-Id": requestId,
  });
  if (identity.setCookie) headers.append("Set-Cookie", identity.setCookie);

  const log = (
    status: CompanionStatus,
    code: string | null,
    remaining: number,
    retrieval: { category?: string | null; retrieved?: number; topScore?: number | null } = {},
  ) =>
    deps.log({
      event: "mille.ask",
      requestId,
      status,
      code,
      category: retrieval.category ?? null,
      retrieved: retrieval.retrieved ?? 0,
      topScore: retrieval.topScore ?? null,
      latencyMs: Date.now() - startedAt,
      remaining,
    });

  const done = (
    status: CompanionStatus,
    code: CompanionErrorCode,
    remaining: number,
    retrieval?: Parameters<typeof log>[3],
  ): Response => {
    log(status, code, remaining, retrieval);
    const event: CompanionEvent = {
      type: "done",
      status,
      remaining,
      links: [],
      code,
      message: messageFor(code, copy, config.dailyAnswerLimit),
    };
    return new Response(serializeEvent(event), { status: 200, headers });
  };

  const remainingToday = async (): Promise<number> => {
    try {
      return Math.max(0, config.dailyAnswerLimit - (await deps.store.used(identity.key, now)));
    } catch {
      return 0;
    }
  };

  // Hidden abuse ceiling and burst window (§18–§19). Every validated
  // submission counts, including the ones rejected below.
  let counts: { daily: number; burst: number };
  try {
    counts = await deps.store.recordSubmission(identity.key, now, config.burstWindowSeconds);
  } catch {
    return done("error", "TEMPORARILY_UNAVAILABLE", 0);
  }
  if (counts.daily > config.dailySubmissionLimit) {
    return done("error", "TEMPORARILY_UNAVAILABLE", await remainingToday());
  }
  const bursting = counts.burst > config.burstLimit;
  // No cookie and no fingerprint: per-identity limits cannot hold (§19).
  const unidentified = !identity.fromCookie && !visitorId;
  if (config.turnstile && (bursting || unidentified)) {
    if (!turnstileToken)
      return done("challenge_required", "CHALLENGE_REQUIRED", await remainingToday());
    if (!(await deps.verifyTurnstile(turnstileToken))) {
      return done("challenge_required", "CHALLENGE_FAILED", await remainingToday());
    }
  } else if (bursting) {
    return done("error", "TEMPORARILY_UNAVAILABLE", await remainingToday());
  }

  const verdict = classifyQuestion(question, deps.owner);
  if (verdict.kind === "off_topic") return done("off_topic", "OFF_TOPIC", await remainingToday());
  const plan = planRetrieval(question, verdict, context);
  if (plan.kind === "off_topic") return done("off_topic", "OFF_TOPIC", await remainingToday());

  let reservation: Reservation;
  let remaining: number;
  try {
    const reserved = await deps.store.reserve(identity.key, now, {
      daily: config.dailyAnswerLimit,
      global: config.globalDailyLimit,
    });
    if (!reserved.ok) {
      return reserved.reason === "quota"
        ? done("quota_reached", "QUOTA_REACHED", 0)
        : done("error", "TEMPORARILY_UNAVAILABLE", reserved.remaining);
    }
    reservation = reserved.reservation;
    remaining = reserved.remaining;
  } catch {
    return done("error", "TEMPORARILY_UNAVAILABLE", await remainingToday());
  }
  const refund = async () => {
    try {
      await deps.store.refund(reservation);
    } catch {
      // If the store is unreachable the slot stays spent until its day key expires.
    }
  };

  let found: SearchResponse;
  try {
    found = await withTimeout(
      deps.rag.search(plan.request),
      deps.timeouts?.retrievalMs ?? LIMITS.retrievalTimeoutMs,
    );
  } catch {
    await refund();
    return done("error", "RAG_UNAVAILABLE", remaining + 1);
  }

  const evidence = judgeEvidence(found.matches, verdict);
  const facts = evidence.kind === "answer" ? evidence.facts : [];
  const retrieval = {
    category: facts[0]?.category ?? verdict.categories[0] ?? null,
    retrieved: found.matches.length,
    topScore: found.matches[0]?.score ?? null,
  };
  if (evidence.kind !== "answer") {
    await refund();
    return evidence.kind === "portfolio_unknown"
      ? done("portfolio_unknown", "PORTFOLIO_UNKNOWN", remaining + 1, retrieval)
      : done("off_topic", "OFF_TOPIC", remaining + 1, retrieval);
  }

  const links = trustedLinks(facts);
  const nextContext = signContext(
    {
      d: utcDay(now),
      k: identity.key.slice(0, 16),
      c: retrieval.category ?? "profile",
      s: facts.map((fact) => fact.sourceId).slice(0, LIMITS.maxContextSources),
    },
    config.secrets.current,
  );
  const messages = buildGroundedMessages({
    owner: deps.owner,
    facts,
    question,
    context: context ? { category: context.c, sources: context.s } : null,
    copy,
  });
  const refusals: Refusal[] = [
    { status: "portfolio_unknown", code: "PORTFOLIO_UNKNOWN", text: comparable(copy.unknown) },
    { status: "off_topic", code: "OFF_TOPIC", text: comparable(copy.offTopic) },
  ];

  // Two different stops: the visitor leaving (stop sending, keep accounting)
  // and the provider being cancelled (timeouts also do this).
  const generation = new AbortController();
  let clientGone = false;
  const disconnect = () => {
    clientGone = true;
    generation.abort();
  };
  request.signal?.addEventListener("abort", disconnect, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(output) {
      const send = (event: CompanionEvent) => {
        if (clientGone) return;
        try {
          output.enqueue(encodeEvent(event));
        } catch {
          disconnect();
        }
      };

      send({ type: "start", remaining });
      let committed = false;
      let failure: CompanionErrorCode | null = null;
      // Text held back while it could still be a refusal (see `refusalFor`).
      let held = "";
      let refusal: Refusal | null = null;
      try {
        const pieces = deps.provider.generate(
          {
            messages,
            question,
            facts,
            ownerShortName: deps.owner.shortName,
            cacheable: context === null,
          },
          generation.signal,
        );
        for await (const piece of guarded(pieces, generation, {
          firstTokenMs: deps.timeouts?.firstTokenMs ?? LIMITS.firstTokenTimeoutMs,
          totalMs: deps.timeouts?.totalMs ?? LIMITS.totalAnswerTimeoutMs,
        })) {
          if (clientGone) break;
          if (!piece) continue;
          if (!committed) {
            held += piece;
            if (refusalFor(held, refusals)) continue;
            // First useful text: from here the answer counts, even if the
            // visitor aborts (§16). Before it, every failure is refunded.
            committed = true;
            await deps.store.commit(reservation).catch(() => {
              // Uncommitted slots stay counted; nothing to undo.
            });
            send({ type: "delta", text: held });
            continue;
          }
          send({ type: "delta", text: piece });
        }
        if (!committed && !clientGone) {
          refusal = refusalFor(held, refusals);
          if (!refusal) failure = "PROVIDER_ERROR";
        }
      } catch (error) {
        failure =
          error instanceof ProviderTimeoutError && !committed
            ? "PROVIDER_TIMEOUT"
            : "PROVIDER_ERROR";
      }

      if (!committed) await refund();
      const finalRemaining = committed ? remaining : remaining + 1;
      if (refusal && failure === null) {
        log(refusal.status, refusal.code, finalRemaining, retrieval);
        send({
          type: "done",
          status: refusal.status,
          remaining: finalRemaining,
          links: [],
          code: refusal.code,
          message: messageFor(refusal.code, copy, config.dailyAnswerLimit),
        });
      } else if (clientGone && failure === null) {
        log("error", "CLIENT_ABORTED", finalRemaining, retrieval);
      } else if (failure) {
        log("error", failure, finalRemaining, retrieval);
        send({
          type: "done",
          status: "error",
          remaining: finalRemaining,
          links: [],
          code: failure,
          message: messageFor(failure, copy, config.dailyAnswerLimit),
        });
      } else {
        log("answer", null, finalRemaining, retrieval);
        send({ type: "done", status: "answer", remaining, links, contextToken: nextContext });
      }
      try {
        output.close();
      } catch {
        // Already cancelled by the client.
      }
    },
    cancel() {
      disconnect();
    },
  });

  return new Response(stream, { status: 200, headers });
}
