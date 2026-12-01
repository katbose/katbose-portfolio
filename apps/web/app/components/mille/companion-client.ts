import type {
  AnswerLink,
  CompanionErrorCode,
  CompanionEvent,
  CompanionStatus,
} from "../../lib/companion/stream";
import type { CatMood } from "./MilleCat";

/**
 * Mille's browser side, kept free of React and the DOM so it is unit-tested
 * directly: the NDJSON reader, the conversation reducer, the cat's mood, and
 * the two API calls (docs/mille/api-contract.md).
 */

/** Mirrors `LIMITS.maxQuestionChars` on the server (asserted by the tests). */
export const MAX_QUESTION_CHARS = 500;

export const ASK_URL = "/api/companion/ask";
export const STATUS_URL = "/api/companion/status";

export interface Turn {
  question: string;
  answer: string;
  /** Null while the answer is pending. */
  status: CompanionStatus | null;
  code?: CompanionErrorCode;
  message?: string;
  links: AnswerLink[];
}

export interface ChatState {
  turns: Turn[];
  phase: "idle" | "sending" | "streaming";
  /** Null until the status endpoint has answered. */
  remaining: number | null;
  limit: number | null;
  available: boolean;
  /** Carries follow-ups ("tell me more") to the server; set by answers only. */
  contextToken: string | null;
  /** Turnstile's public site key, when the server may ask for a challenge. */
  challengeSiteKey: string | null;
  /**
   * Whether the server holds this browser's identity cookie. Null until the
   * status endpoint answers; only an explicit false calls for a visitor id.
   */
  identified: boolean | null;
}

export const initialChat: ChatState = {
  turns: [],
  phase: "idle",
  remaining: null,
  limit: null,
  available: true,
  contextToken: null,
  challengeSiteKey: null,
  identified: null,
};

export type ChatAction =
  | {
      type: "status";
      available: boolean;
      remaining: number;
      limit: number;
      challengeSiteKey: string | null;
      identified: boolean;
    }
  | { type: "unavailable" }
  /** Today's conversation, read back from this browser (plan §49). */
  | { type: "restore"; turns: Turn[]; contextToken: string | null }
  | { type: "ask"; question: string }
  /** Ask the last question again, after a challenge was answered. */
  | { type: "retry" }
  | { type: "event"; event: CompanionEvent }
  | { type: "failed"; code: CompanionErrorCode; message: string };

function updateLast(state: ChatState, update: (turn: Turn) => Turn): ChatState {
  const last = state.turns[state.turns.length - 1];
  if (!last) return state;
  return { ...state, turns: [...state.turns.slice(0, -1), update(last)] };
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "status":
      return {
        ...state,
        available: action.available,
        remaining: action.remaining,
        limit: action.limit,
        challengeSiteKey: action.challengeSiteKey,
        identified: action.identified,
      };
    case "unavailable":
      return { ...state, available: false };
    case "restore":
      // Never over a conversation already under way.
      return state.turns.length > 0
        ? state
        : { ...state, turns: action.turns, contextToken: action.contextToken };
    case "ask":
      return {
        ...state,
        phase: "sending",
        turns: [...state.turns, { question: action.question, answer: "", status: null, links: [] }],
      };
    case "retry":
      return updateLast({ ...state, phase: "sending" }, (turn) => ({
        question: turn.question,
        answer: "",
        status: null,
        links: [],
      }));
    case "failed":
      return updateLast({ ...state, phase: "idle" }, (turn) => ({
        ...turn,
        status: "error",
        code: action.code,
        message: action.message,
      }));
    case "event": {
      // Any stream means the server resolved an identity and set its cookie.
      const { event } = action;
      if (event.type === "start") {
        return { ...state, phase: "streaming", remaining: event.remaining, identified: true };
      }
      if (event.type === "delta") {
        return updateLast({ ...state, phase: "streaming" }, (turn) => ({
          ...turn,
          answer: turn.answer + event.text,
        }));
      }
      return updateLast(
        {
          ...state,
          phase: "idle",
          remaining: event.remaining,
          contextToken: event.contextToken ?? state.contextToken,
          identified: true,
        },
        (turn) => ({
          ...turn,
          status: event.status,
          code: event.code,
          message: event.message,
          links: event.links,
        }),
      );
    }
  }
}

/** The cat's reaction to the conversation (plan §6.1, locked). */
export function moodFor(state: ChatState): CatMood {
  if (!state.available) return "sleepy";
  if (state.phase === "sending") return "thinking";
  if (state.phase === "streaming") return "talking";
  const last = state.turns[state.turns.length - 1];
  if (!last) return state.remaining === 0 ? "sleepy" : "idle";
  switch (last.status) {
    case "answer":
      return "happy";
    case "quota_reached":
      return "sleepy";
    case "off_topic":
      return "confused";
    case "portfolio_unknown":
      return "puzzled";
    case "error":
      return "sorry";
    default:
      return "idle";
  }
}

/**
 * Two or three starters at a time (plan §11), rotating by UTC day so a
 * returning visitor meets the others. `day` counts days since the epoch.
 */
export function pickSuggestions(all: string[], day: number, count = 3): string[] {
  if (all.length <= count) return all;
  const start = day % all.length;
  return [...all.slice(start), ...all.slice(0, start)].slice(0, count);
}

/** Plan §51's analytics events. None carries question or answer text. */
export type MilleEventName =
  | "cat_revealed"
  | "dialog_opened"
  | "question_submitted"
  | "answer_success"
  | "off_topic"
  | "portfolio_unknown"
  | "quota_reached"
  | "challenge_required"
  | "api_error";

const OUTCOME_EVENTS: Record<CompanionStatus, MilleEventName> = {
  answer: "answer_success",
  off_topic: "off_topic",
  portfolio_unknown: "portfolio_unknown",
  quota_reached: "quota_reached",
  challenge_required: "challenge_required",
  error: "api_error",
};

/** The event an action reports once a question is settled, if any. */
export function outcomeEvent(
  action: ChatAction,
): { name: MilleEventName; code?: CompanionErrorCode } | null {
  if (action.type === "failed") return { name: "api_error", code: action.code };
  if (action.type !== "event" || action.event.type !== "done") return null;
  const { status, code } = action.event;
  return status === "error" ? { name: "api_error", code } : { name: OUTCOME_EVENTS[status] };
}

/**
 * How much the cat moves (plan §7, locked): the more the visitor is engaged,
 * the less she competes with the text. The page's trigger moves at 1.
 */
export function motionFor(state: ChatState): number {
  if (state.phase !== "idle") return 0.3;
  return state.turns[state.turns.length - 1]?.status === "answer" ? 0.15 : 0.5;
}

/** Today's conversation, kept in this browser until 00:00 UTC (plan §49). */
export const HISTORY_KEY = "mille.history.v1";
const MAX_STORED_TURNS = 20;
const STATUSES = new Set<CompanionStatus>([
  "answer",
  "off_topic",
  "portfolio_unknown",
  "quota_reached",
  "challenge_required",
  "error",
]);

type HistoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Root-relative or https; `//host` and `/\host` leave the site (as in grounding.ts). */
const SAFE_HREF = /^(\/(?![/\\])|https:\/\/)/;

/** Stored data is untrusted: anything malformed is dropped, links included. */
function storedTurn(value: unknown): Turn | null {
  const turn = value as Partial<Turn> | null;
  if (
    typeof turn?.question !== "string" ||
    typeof turn.answer !== "string" ||
    !STATUSES.has(turn.status as CompanionStatus)
  ) {
    return null;
  }
  const links = Array.isArray(turn.links)
    ? turn.links.filter(
        (link): link is AnswerLink =>
          typeof link?.label === "string" &&
          typeof link.href === "string" &&
          SAFE_HREF.test(link.href),
      )
    : [];
  return {
    question: turn.question,
    answer: turn.answer,
    status: turn.status as CompanionStatus,
    message: typeof turn.message === "string" ? turn.message : undefined,
    links,
  };
}

export function readHistory(
  storage: HistoryStorage,
  today: string,
): { turns: Turn[]; contextToken: string | null } | null {
  try {
    const raw = storage.getItem(HISTORY_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { date?: unknown; turns?: unknown; contextToken?: unknown };
    if (stored.date !== today || !Array.isArray(stored.turns)) {
      storage.removeItem(HISTORY_KEY);
      return null;
    }
    const turns = stored.turns.map(storedTurn).filter((turn): turn is Turn => turn !== null);
    const contextToken = typeof stored.contextToken === "string" ? stored.contextToken : null;
    return { turns, contextToken };
  } catch {
    return null;
  }
}

export function writeHistory(storage: HistoryStorage, today: string, state: ChatState): void {
  const turns = state.turns.filter((turn) => turn.status !== null).slice(-MAX_STORED_TURNS);
  try {
    if (turns.length === 0) {
      storage.removeItem(HISTORY_KEY);
    } else {
      storage.setItem(
        HISTORY_KEY,
        JSON.stringify({ date: today, turns, contextToken: state.contextToken }),
      );
    }
  } catch {
    // Storage may be full or disabled (private browsing): history is a nicety.
  }
}

/** Events from an NDJSON body, one per line, however the bytes are chunked. */
export async function* readNdjson(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<CompanionEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) yield JSON.parse(line) as CompanionEvent;
        newline = buffer.indexOf("\n");
      }
      if (done) break;
    }
    const rest = buffer.trim();
    if (rest) yield JSON.parse(rest) as CompanionEvent;
  } finally {
    reader.releaseLock();
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function loadStatus(fetchImpl: FetchLike, signal?: AbortSignal): Promise<ChatAction> {
  try {
    const response = await fetchImpl(STATUS_URL, { signal, cache: "no-store" });
    if (!response.ok) return { type: "unavailable" };
    const body = (await response.json()) as {
      available?: unknown;
      remaining?: unknown;
      limit?: unknown;
      challengeSiteKey?: unknown;
      identified?: unknown;
    };
    if (typeof body.remaining !== "number" || typeof body.limit !== "number") {
      return { type: "unavailable" };
    }
    return {
      type: "status",
      available: body.available !== false,
      remaining: body.remaining,
      limit: body.limit,
      challengeSiteKey: typeof body.challengeSiteKey === "string" ? body.challengeSiteKey : null,
      identified: body.identified !== false,
    };
  } catch {
    return { type: "unavailable" };
  }
}

/**
 * Asks one question and dispatches what the server streams back. Failures
 * become a `failed` action carrying the server's own copy when it sent one,
 * otherwise `unavailableMessage`. Nothing is dispatched once `signal` aborts.
 */
export async function askCompanion(
  question: string,
  contextToken: string | null,
  dispatch: (action: ChatAction) => void,
  options: {
    signal: AbortSignal;
    unavailableMessage: string;
    /** A Turnstile token answering the server's challenge (plan §19). */
    turnstileToken?: string;
    /** FingerprintJS's id, sent only while the browser has no identity cookie (plan §13). */
    visitorId?: string;
    fetchImpl?: FetchLike;
  },
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const { signal, turnstileToken, visitorId } = options;
  const fail = (code: CompanionErrorCode, message = options.unavailableMessage) => {
    if (!signal.aborted) dispatch({ type: "failed", code, message });
  };
  const send = (token: string | null) =>
    fetchImpl(ASK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        question,
        ...(token ? { contextToken: token } : {}),
        ...(visitorId ? { visitorId } : {}),
        ...(turnstileToken ? { turnstileToken } : {}),
      }),
      signal,
    });

  let response: Response;
  try {
    response = await send(contextToken);
    // Follow-up tokens expire at 00:00 UTC (and with the cookie): ask afresh.
    if (response.status === 400 && contextToken) response = await send(null);
  } catch {
    return fail("TEMPORARILY_UNAVAILABLE");
  }

  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !response.body || !type.includes("ndjson")) {
    const body = (await response.json().catch(() => null)) as {
      code?: CompanionErrorCode;
      message?: string;
    } | null;
    return fail(body?.code ?? "TEMPORARILY_UNAVAILABLE", body?.message);
  }

  let finished = false;
  try {
    for await (const event of readNdjson(response.body)) {
      if (signal.aborted) return;
      dispatch({ type: "event", event });
      if (event.type === "done") finished = true;
    }
  } catch {
    // A dropped connection mid-answer: handled below like a missing `done`.
  }
  if (!finished) fail("PROVIDER_ERROR");
}
