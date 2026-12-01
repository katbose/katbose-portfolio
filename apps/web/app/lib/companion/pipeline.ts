import { LIMITS } from "./config";
import type { ContextPayload } from "./context-token";
import { selectFacts } from "./grounding";
import { PROFILE_SOURCE_ID } from "./knowledge";
import type { SearchMatch, SearchRequest } from "./rag-client";
import type { ScopeVerdict } from "./scope";

/**
 * The decisions between "the question passed the scope guard" and "we have
 * evidence to answer with", shared by the HTTP handler and `mille:eval` so
 * the evaluation measures exactly what visitors get.
 */

type Candidate = Extract<ScopeVerdict, { kind: "candidate" }>;

/** Follow-ups: every cited source, or just the one an ordinal points at. */
export function contextSources(sources: readonly string[], ordinal: number | null): string[] {
  if (ordinal === null) return [...sources];
  const base = (id: string) => id.split("#")[0] ?? id;
  const bases = [...new Set(sources.map(base))];
  const chosen = ordinal === -1 ? bases[bases.length - 1] : bases[ordinal];
  if (chosen === undefined) return [...sources];
  return sources.filter((id) => base(id) === chosen);
}

export type RetrievalPlan = { kind: "off_topic" } | { kind: "search"; request: SearchRequest };

export function planRetrieval(
  question: string,
  verdict: Candidate,
  context: ContextPayload | null,
): RetrievalPlan {
  let preferredSourceIds: string[] = [];
  if (verdict.followUp && context && context.s.length > 0) {
    preferredSourceIds = contextSources(context.s, verdict.ordinal);
  } else if (verdict.terms.length === 0) {
    // Nothing to search for: either a question about the owner as a person
    // ("who is he?"), or noise that has no topic at all.
    if (!verdict.aboutOwner) return { kind: "off_topic" };
    preferredSourceIds = [PROFILE_SOURCE_ID];
  }
  return {
    kind: "search",
    request: {
      query: question,
      preferredCategories: verdict.categories,
      preferredSourceIds,
      limit: LIMITS.retrievalLimit,
    },
  };
}

export type EvidenceOutcome =
  | { kind: "answer"; facts: SearchMatch[] }
  | { kind: "portfolio_unknown" }
  | { kind: "off_topic" };

/** Weak evidence never reaches a model: unknown if cued, off-topic if not (§57). */
export function judgeEvidence(
  matches: readonly SearchMatch[],
  verdict: Candidate,
): EvidenceOutcome {
  const facts = selectFacts(matches, verdict.categories);
  if (facts.length > 0) return { kind: "answer", facts };
  return verdict.cued ? { kind: "portfolio_unknown" } : { kind: "off_topic" };
}
