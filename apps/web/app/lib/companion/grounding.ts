import { LIMITS } from "./config";
import type { Category } from "./knowledge";
import type { SearchMatch } from "./rag-client";
import type { AnswerLink } from "./stream";

/** Facts within this fraction of the best score stay; weaker ones are noise. */
const RELATIVE_CUTOFF = 0.6;

/**
 * Chooses the evidence an answer may use (D-20).
 *
 * Below the absolute threshold nothing counts as evidence. When the question
 * names a topic and a fact from that topic qualifies, facts from other topics
 * must beat it to stay, so "where does he work" is answered from experience,
 * not from essays that happen to say "work".
 */
export function selectFacts(
  matches: readonly SearchMatch[],
  preferredCategories: readonly Category[],
): SearchMatch[] {
  const qualifying = matches.filter((match) => match.score >= LIMITS.answerThreshold);
  const best = qualifying[0]?.score ?? 0;
  let facts = qualifying.filter((match) => match.score >= best * RELATIVE_CUTOFF);

  const preferred = new Set(preferredCategories);
  const topical = facts.filter((match) => preferred.has(match.category));
  const bestTopical = topical[0]?.score;
  if (bestTopical !== undefined) {
    facts = facts.filter((match) => preferred.has(match.category) || match.score > bestTopical);
  }
  return facts.slice(0, LIMITS.maxFacts);
}

/**
 * A link a visitor may follow: root-relative, or https. `//host` and `/\host`
 * look root-relative but leave the site, since browsers read `\` as `/`.
 */
const SAFE_HREF = /^(\/(?![/\\])|https:\/\/)/;

/**
 * Answer links, built only from the trusted `href` of facts the answer used
 * (plan §46). The model never supplies a link.
 */
export function trustedLinks(facts: readonly SearchMatch[]): AnswerLink[] {
  const links: AnswerLink[] = [];
  const seen = new Set<string>();
  for (const fact of facts) {
    if (seen.has(fact.href)) continue;
    if (!SAFE_HREF.test(fact.href)) continue;
    seen.add(fact.href);
    links.push({ label: fact.linkLabel, href: fact.href });
    if (links.length === LIMITS.maxLinks) break;
  }
  return links;
}
