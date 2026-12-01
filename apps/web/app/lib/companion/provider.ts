import type { GroundedMessages } from "./prompt";
import type { SearchMatch } from "./rag-client";
import { splitSentences, uniqueTerms, wordCount } from "./text";

/**
 * Generation boundary (plan §41). The application depends on this interface,
 * not on a vendor SDK: the AI Gateway provider (provider-gateway.ts) and the
 * local extractive one are interchangeable without touching the API or the UI.
 */

export interface GroundedRequest {
  /** The grounded prompt (see prompt.ts) for model-backed providers. */
  messages: GroundedMessages;
  question: string;
  facts: readonly SearchMatch[];
  ownerShortName: string;
  /** A first-turn question with no conversation context: safe to cache (plan §43). */
  cacheable: boolean;
}

export interface AIProvider {
  readonly name: string;
  /** Yields answer text. Throws on failure; stops early when `signal` aborts. */
  generate(request: GroundedRequest, signal: AbortSignal): AsyncIterable<string>;
}

const TARGET_WORDS = 120;
/** Facts this short are one thought (a skills line, a contact card): quote them whole. */
const WHOLE_FACT_WORDS = 100;
const SENTENCES_PER_FACT = 3;
const FACTS_PER_ANSWER = 3;

function terminated(sentence: string): string {
  return /[.!?…]["”')\]]*$/.test(sentence) ? sentence : `${sentence}.`;
}

function hits(sentence: string, questionTerms: ReadonlySet<string>): number {
  return uniqueTerms(sentence).filter((term) => questionTerms.has(term)).length;
}

/**
 * The sentences of a fact worth quoting. Short facts whole; otherwise the
 * fact's lead sentence (it names the role, project, or paper) followed by the
 * sentences that best match the question. Posts skip the lead: their chunks
 * start mid-essay, so only matching sentences carry meaning.
 *
 * A `supporting` fact (a different kind of source than the best one) adds
 * only sentences that match the question, so it cannot pad the answer with
 * unrelated material.
 */
function pickSentences(
  fact: SearchMatch,
  questionTerms: ReadonlySet<string>,
  supporting: boolean,
): string[] {
  const sentences = splitSentences(fact.content).map(terminated);
  if (sentences.length === 0) return [];
  if (!supporting && wordCount(fact.content) <= WHOLE_FACT_WORDS) return sentences;

  const skipLead = supporting || fact.sourceType === "post";
  // A supporting sentence must match more than one term of a longer question.
  const minHits = supporting ? Math.min(2, questionTerms.size) : 1;
  const candidates = sentences
    .map((sentence, index) => ({ sentence, index, hits: hits(sentence, questionTerms) }))
    .filter((entry) => entry.hits >= Math.max(1, minHits) && (skipLead || entry.index > 0))
    .sort((a, b) => b.hits - a.hits || a.index - b.index);
  const lead = skipLead ? [] : [{ sentence: sentences[0] ?? "", index: 0 }];
  const picked = [...lead, ...candidates.slice(0, SENTENCES_PER_FACT - lead.length)];
  if (picked.length === 0) return supporting ? [] : sentences.slice(0, 1);
  return picked.sort((a, b) => a.index - b.index).map((entry) => entry.sentence);
}

/**
 * A grounded answer assembled only from the retrieved facts: no model, no
 * paraphrase, so it cannot state anything the portfolio does not.
 */
export function composeExtractiveAnswer(request: GroundedRequest): string {
  const questionTerms = new Set(uniqueTerms(request.question));
  const primaryType = request.facts[0]?.sourceType;
  const parts: string[] = [];
  let words = 0;
  for (const fact of request.facts.slice(0, FACTS_PER_ANSWER)) {
    const supporting = fact.sourceType !== primaryType;
    const sentences: string[] = [];
    for (const sentence of pickSentences(fact, questionTerms, supporting)) {
      const size = wordCount(sentence);
      if (words + size > TARGET_WORDS && (parts.length > 0 || sentences.length > 0)) break;
      sentences.push(sentence);
      words += size;
    }
    if (sentences.length === 0) continue;
    const text = sentences.join(" ");
    parts.push(fact.sourceType === "post" ? `In “${fact.title}”: ${text}` : text);
  }
  return `From ${request.ownerShortName}'s portfolio: ${parts.join(" ")}`;
}

/** Splits text into small runs of words, preserving the spaces between them. */
export function* wordRuns(text: string, size: number): Generator<string> {
  const words = text.split(/(?<=\s)/);
  for (let i = 0; i < words.length; i += size) yield words.slice(i, i + size).join("");
}

/** Local stand-in for the model: deterministic, free, and strictly extractive. */
export class LocalExtractiveProvider implements AIProvider {
  readonly name = "local-extractive";

  async *generate(request: GroundedRequest, signal: AbortSignal): AsyncGenerator<string> {
    for (const run of wordRuns(composeExtractiveAnswer(request), 6)) {
      if (signal.aborted) return;
      yield run;
    }
  }
}
