"use client";

import { track } from "@vercel/analytics";
import { ArrowUp, X } from "lucide-react";
import { type CSSProperties, type FormEvent, useEffect, useReducer, useRef, useState } from "react";
import { companionCopy } from "../../lib/companion/copy";
import type { AnswerLink } from "../../lib/companion/stream";
import {
  askCompanion,
  type ChatAction,
  chatReducer,
  initialChat,
  loadStatus,
  MAX_QUESTION_CHARS,
  moodFor,
  motionFor,
  outcomeEvent,
  pickSuggestions,
  readHistory,
  writeHistory,
} from "./companion-client";
import { visitorId } from "./fingerprint";
import { MilleCat } from "./MilleCat";
import { TurnstileChallenge } from "./TurnstileChallenge.client";

/** localStorage, or null where the browser refuses it (some private modes). */
function browserStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const DAY_MS = 86_400_000;
const utcToday = () => new Date().toISOString().slice(0, 10);

let revealReported = false;
/**
 * Plan §51's `cat_revealed`, once per page load. It lives in this lazy chunk,
 * which the trigger fetches on reveal anyway, so the trigger stays tiny.
 */
export function reportReveal() {
  if (revealReported) return;
  revealReported = true;
  track("cat_revealed");
}

/** Whether a pointer landed outside the element's box, on the backdrop. */
function outside(element: HTMLElement, point: { clientX: number; clientY: number }): boolean {
  const box = element.getBoundingClientRect();
  return (
    point.clientX < box.left ||
    point.clientX > box.right ||
    point.clientY < box.top ||
    point.clientY > box.bottom
  );
}

export interface MilleDialogProps {
  open: boolean;
  onClose: () => void;
  ownerName: string;
  suggestions: string[];
}

function AnswerLinks({ links, onNavigate }: { links: AnswerLink[]; onNavigate: () => void }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-2">
      {links.map((link) => {
        const external = !link.href.startsWith("/");
        return (
          <li key={link.href}>
            <a
              href={link.href}
              onClick={external ? undefined : onNavigate}
              target={external ? "_blank" : undefined}
              rel={external ? "noopener noreferrer" : undefined}
              className="inline-flex rounded-full border border-violet-200 dark:border-violet-500/40 px-2.5 py-1 pointer-coarse:py-2.5 text-xs font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-500/10"
            >
              {link.label} →
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Mille's conversation, loaded only when the visitor first opens it. A native
 * modal `<dialog>` provides focus containment, Esc, and the top layer; a press
 * outside the card closes it too (plan §10.3). The answer keeps streaming if
 * the dialog is closed mid-answer.
 */
export function MilleDialog({ open, onClose, ownerName, suggestions }: MilleDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const inflight = useRef<AbortController | null>(null);
  const pressedOutside = useRef(false);
  const [state, dispatch] = useReducer(chatReducer, initialChat);
  const [draft, setDraft] = useState("");
  const [explainQuota, setExplainQuota] = useState(false);
  const copy = companionCopy(ownerName);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
      input.current?.focus();
      track("dialog_opened");
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  // The allowance can change in another tab, so it is re-read on every open.
  useEffect(() => {
    if (!open) return;
    const status = new AbortController();
    loadStatus(fetch, status.signal).then((action) => {
      if (!status.signal.aborted) dispatch(action);
    });
    return () => status.abort();
  }, [open]);

  useEffect(() => () => inflight.current?.abort(), []);

  // Without a cookie, FingerprintJS starts while the visitor reads the
  // starters, so the first question rarely waits for it (plan §13).
  useEffect(() => {
    if (state.identified === false && state.available) void visitorId();
  }, [state.identified, state.available]);

  // Today's conversation survives a reload, and is gone at 00:00 UTC (plan §49).
  // The first run only reads, so nothing is written over the stored history.
  const restored = useRef(false);
  useEffect(() => {
    const storage = browserStorage();
    if (!restored.current) {
      restored.current = true;
      const history = storage && readHistory(storage, utcToday());
      if (history && history.turns.length > 0) dispatch({ type: "restore", ...history });
      return;
    }
    if (storage && state.phase === "idle") writeHistory(storage, utcToday(), state);
  }, [state]);

  const lastAnswer = state.turns[state.turns.length - 1]?.answer;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever the transcript grows
  useEffect(() => {
    const element = transcript.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [state.turns.length, lastAnswer]);

  const busy = state.phase !== "idle";
  const exhausted = state.remaining === 0;
  const closed = exhausted || !state.available;
  const starters = pickSuggestions(suggestions, Math.floor(Date.now() / DAY_MS));

  /** Every server outcome, reported as plan §51's event (never the text). */
  function settle(action: ChatAction) {
    dispatch(action);
    const outcome = outcomeEvent(action);
    if (outcome) track(outcome.name, outcome.code ? { code: outcome.code } : undefined);
  }

  /** Sends a question; without a cookie, with FingerprintJS's id if ready in time. */
  async function send(question: string, turnstileToken?: string) {
    const controller = new AbortController();
    inflight.current = controller;
    const id = state.identified === false ? await visitorId() : null;
    if (controller.signal.aborted) return;
    await askCompanion(question, state.contextToken, settle, {
      signal: controller.signal,
      unavailableMessage: copy.unavailable,
      turnstileToken,
      visitorId: id ?? undefined,
    });
  }

  function ask(question: string) {
    const text = question.trim();
    if (!text || busy || closed) return;
    setDraft("");
    dispatch({ type: "ask", question: text });
    track("question_submitted");
    void send(text);
  }

  /** The challenge was answered: ask the same question again with the token. */
  function answerChallenge(question: string, turnstileToken: string) {
    dispatch({ type: "retry" });
    void send(question, turnstileToken);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    ask(draft);
  }

  const placeholder = !state.available
    ? copy.unavailable
    : exhausted
      ? "Back after 00:00 UTC"
      : `Ask about ${ownerName}'s work…`;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc is the modal dialog's native keyboard dismissal
    <dialog
      ref={dialog}
      onClose={onClose}
      onPointerDown={(event) => {
        pressedOutside.current = outside(event.currentTarget, event);
      }}
      onClick={(event) => {
        // Both ends of the press must land on the backdrop: a text selection
        // dragged out of the input ends there too, and must not dismiss.
        const dismiss =
          pressedOutside.current &&
          event.target === event.currentTarget &&
          outside(event.currentTarget, event);
        pressedOutside.current = false;
        if (dismiss) event.currentTarget.close();
      }}
      aria-labelledby="mille-title"
      aria-describedby="mille-note"
      className="fixed inset-x-3 top-auto bottom-3 m-0 hidden max-h-[min(34rem,calc(100dvh-1.5rem))] w-auto max-w-none flex-col overflow-hidden rounded-3xl border border-gray-200 bg-white p-0 text-gray-900 shadow-2xl open:flex backdrop:bg-black/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-gray-100 dark:backdrop:bg-black/60 sm:[--mille-top:max(0.75rem,min(25vh,calc(100dvh_-_36.75rem)))] sm:top-(--mille-top) sm:right-[5.75rem] sm:bottom-auto sm:left-auto sm:max-h-[min(36rem,calc(100dvh_-_var(--mille-top)_-_0.75rem))] sm:w-[22rem]"
    >
      <header className="flex items-center gap-3 border-b border-gray-100 px-4 py-3 dark:border-zinc-800">
        <MilleCat
          mood={moodFor(state)}
          style={{ "--motion": motionFor(state) } as CSSProperties}
          className="h-14 w-14 shrink-0 text-black dark:text-white"
        />
        <div className="min-w-0 flex-1">
          <h2 id="mille-title" className="text-base font-semibold">
            Mille
          </h2>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Answers from {ownerName}'s portfolio
          </p>
        </div>
        {state.remaining !== null && state.limit !== null && (
          <button
            type="button"
            onClick={() => setExplainQuota((shown) => !shown)}
            aria-expanded={explainQuota}
            aria-controls="mille-quota"
            aria-label={`${state.remaining} of ${state.limit} questions left today`}
            title={`${state.remaining} of ${state.limit} questions left today`}
            data-spent={state.remaining === 0}
            className="relative grid h-6 w-6 shrink-0 place-items-center rounded-full bg-violet-600 text-xs font-semibold tabular-nums text-white after:absolute after:-inset-2.5 data-[spent=true]:bg-gray-200 data-[spent=true]:text-gray-600 dark:data-[spent=true]:bg-zinc-700 dark:data-[spent=true]:text-gray-300"
          >
            {state.remaining}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Mille"
          className="rounded-full p-2 pointer-coarse:p-3.5 text-gray-500 hover:bg-gray-100 hover:text-black dark:text-gray-400 dark:hover:bg-zinc-800 dark:hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </header>
      <p
        id="mille-quota"
        hidden={!explainQuota || state.remaining === null}
        className="border-b border-gray-100 px-4 py-2 text-xs text-gray-600 dark:border-zinc-800 dark:text-gray-300"
      >
        {state.remaining} of {state.limit} questions left today. More after 00:00 UTC.
      </p>

      <div
        ref={transcript}
        role="log"
        aria-live="polite"
        aria-busy={busy}
        className="min-h-40 flex-1 space-y-4 overflow-y-auto px-4 py-4 text-sm"
      >
        {state.turns.length === 0 ? (
          <div>
            <p className="leading-relaxed text-gray-600 dark:text-gray-300">
              Hi, I'm Mille. Ask me about {ownerName}'s projects, experience, stack, or writing.
            </p>
            {starters.length > 0 && !closed && (
              <ul className="mt-3 flex flex-wrap gap-2">
                {starters.map((suggestion) => (
                  <li key={suggestion}>
                    <button
                      type="button"
                      onClick={() => ask(suggestion)}
                      disabled={busy}
                      className="rounded-full border border-gray-200 px-3 py-1.5 pointer-coarse:py-3 text-xs text-gray-700 hover:border-violet-300 hover:text-violet-700 disabled:opacity-50 dark:border-zinc-700 dark:text-gray-300 dark:hover:border-violet-500/60 dark:hover:text-violet-300"
                    >
                      {suggestion}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          state.turns.map((turn, index) => (
            <div key={index} className="space-y-2">
              <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-violet-600 px-3 py-2 text-white">
                {turn.question}
              </p>
              <div className="w-fit max-w-[90%] rounded-2xl rounded-bl-md bg-gray-100 px-3 py-2 dark:bg-zinc-800">
                {turn.answer ? (
                  <p className="whitespace-pre-wrap leading-relaxed">
                    {turn.answer}
                    {turn.status === null && (
                      <span aria-hidden="true" className="ml-0.5 animate-pulse">
                        ▍
                      </span>
                    )}
                  </p>
                ) : (
                  turn.status === null && (
                    <p className="text-gray-500 dark:text-gray-400">
                      Looking through the portfolio…
                    </p>
                  )
                )}
                {turn.message && (
                  <p
                    className={
                      turn.answer
                        ? "mt-2 text-xs text-gray-500 dark:text-gray-400"
                        : "leading-relaxed text-gray-700 dark:text-gray-300"
                    }
                  >
                    {turn.message}
                  </p>
                )}
                {turn.links.length > 0 && <AnswerLinks links={turn.links} onNavigate={onClose} />}
                {turn.status === "challenge_required" &&
                  index === state.turns.length - 1 &&
                  state.challengeSiteKey &&
                  !busy && (
                    <TurnstileChallenge
                      siteKey={state.challengeSiteKey}
                      onToken={(token) => answerChallenge(turn.question, token)}
                      onError={() =>
                        settle({
                          type: "failed",
                          code: "CHALLENGE_FAILED",
                          message: copy.challengeFailed,
                        })
                      }
                    />
                  )}
              </div>
            </div>
          ))
        )}
      </div>

      <form onSubmit={submit} className="border-t border-gray-100 p-3 dark:border-zinc-800">
        <div className="flex items-center gap-2 rounded-full border border-gray-200 py-1 pl-4 pr-1 focus-within:border-violet-400 dark:border-zinc-700 dark:focus-within:border-violet-500">
          <label htmlFor="mille-question" className="sr-only">
            Your question for Mille
          </label>
          <input
            id="mille-question"
            ref={input}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={MAX_QUESTION_CHARS}
            disabled={closed}
            placeholder={placeholder}
            autoComplete="off"
            enterKeyHint="send"
            className="min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none placeholder:text-gray-400 disabled:cursor-not-allowed dark:placeholder:text-zinc-500"
          />
          <button
            type="submit"
            disabled={busy || closed || !draft.trim()}
            aria-label="Send question"
            className="rounded-full bg-violet-600 p-2 pointer-coarse:p-3 text-white transition-opacity hover:bg-violet-700 disabled:opacity-40"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>
        <p id="mille-note" className="mt-2 px-3 text-[11px] text-gray-500 dark:text-gray-400">
          Mille only answers from this portfolio
          {state.limit !== null ? `, ${state.limit} questions a day` : ""}.
          {draft.length > MAX_QUESTION_CHARS - 100 && ` ${draft.length}/${MAX_QUESTION_CHARS}`}
        </p>
      </form>
    </dialog>
  );
}
