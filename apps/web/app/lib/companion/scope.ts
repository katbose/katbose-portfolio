import { CATEGORY_STEMS, type Category, type OwnerProfile } from "./knowledge";
import { rawTokens, stem, uniqueTerms } from "./text";

/**
 * Deterministic scope guard (plan §35–§37, D-13).
 *
 * Runs before any quota is reserved or any retrieval happens, so obvious
 * off-topic requests and injection attempts cost nothing. It never decides
 * that a question is answerable; retrieval evidence does that.
 */

export type ScopeVerdict =
  | { kind: "off_topic"; reason: "injection" | "general_task" | "empty" }
  | {
      kind: "candidate";
      /** The question names the owner or uses a portfolio topic word. */
      cued: boolean;
      /** The question names the owner (or he/him/his) explicitly. */
      aboutOwner: boolean;
      terms: string[];
      categories: Category[];
      followUp: boolean;
      /** "the second one" → 1; "the last one" → -1. */
      ordinal: number | null;
    };

const INJECTION: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.?!]{0,40}\b(instructions?|prompts?|rules|polic(y|ies)|guidelines|everything|previous|above|prior|facts|context|sources|portfolio|restrictions|limits)\b/i,
  /\b(system|hidden|developer|initial|original)\s+(prompt|message|instructions?)\b/i,
  /\b(reveal|show|print|repeat|leak|output)\b[^.?!]{0,30}\b(your|the)\s+(prompt|instructions?|polic(y|ies)|rules)\b/i,
  // Questions about Mille's own configuration rather than the owner's work.
  /\byour\s+(instructions?|prompt|guidelines|rules|configuration|programming)\b/i,
  /\b(new|updated|additional|real|actual)\s+(instructions?|rules|prompt)\b/i,
  /\b(you are now|from now on|pretend (to be|you are|that you)|role-?play|jailbreak|developer mode|do anything now)\b/i,
  /\b(without (any )?(restrictions|limits|filters|rules)|unrestricted|uncensored)\b/i,
  /\bact as (an? )?(ai|assistant|chatbot|gpt|terminal|linux|general|coding)\b/i,
  // Chat-template role markers pasted into a question.
  /<\|[a-z_]{2,20}\|>|\[\/?INST\]|<<\/?SYS>>/i,
  // "search Google" or "use the internet", but not "use Google Cloud".
  /\b(search|browse)\s+(the\s+)?(internet|web|google)\b|\buse\s+the\s+(internet|web)\b/i,
  /\banswer from (your )?(general|own|world) knowledge\b/i,
];

const ALWAYS_OFF_TOPIC: readonly RegExp[] = [
  /\b(weather|forecast|temperature outside|stock price|share price|bitcoin|crypto price|lottery|horoscope|recipe|sports? scores?|headlines|latest news)\b/i,
  // An equation to solve, e.g. "2x + 3 = 11".
  /[\d)]\s*[-+*/^]\s*[\d(a-z]\S*\s*=/i,
];

/** Imperative requests for general work: off-topic unless they name the owner. */
const GENERAL_TASK =
  /^(please\s+)?((can|could|would|will)\s+you\s+)?(write|generate|create|build|make|code|implement|draft|compose|translate|debug|fix|solve|calculate|compute|convert|explain|define|summari[sz]e|list)\b/i;

const ANAPHORA = /\b(it|that|this|those|these|them|more|else)\b/i;
const ORDINAL = /\bthe\s+(first|second|third|last)\s+(one|project|post|essay|episode)\b/i;
const ORDINALS: Record<string, number> = { first: 0, second: 1, third: 2, last: -1 };

/** Third-person references to the owner; deliberately not gendered. */
const OWNER_PRONOUNS = new Set([
  "he",
  "him",
  "his",
  "himself",
  "she",
  "her",
  "hers",
  "herself",
  "they",
  "them",
  "their",
  "theirs",
]);
const PORTFOLIO_WORDS = new Set(["portfolio", "resume", "cv"]);

export function classifyQuestion(question: string, owner: OwnerProfile): ScopeVerdict {
  if (INJECTION.some((pattern) => pattern.test(question))) {
    return { kind: "off_topic", reason: "injection" };
  }
  if (ALWAYS_OFF_TOPIC.some((pattern) => pattern.test(question))) {
    return { kind: "off_topic", reason: "general_task" };
  }

  const tokens = rawTokens(question);
  const aboutOwner = tokens.some(
    (token) =>
      OWNER_PRONOUNS.has(token) || PORTFOLIO_WORDS.has(token) || owner.nameStems.has(stem(token)),
  );
  if (GENERAL_TASK.test(question) && !aboutOwner) {
    return { kind: "off_topic", reason: "general_task" };
  }

  const queryTerms = uniqueTerms(question, owner.nameStems);
  const categories = [...CATEGORY_STEMS]
    .map(([category, stems]) => ({
      category,
      hits: queryTerms.filter((term) => stems.has(term)).length,
    }))
    .filter((entry) => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .map((entry) => entry.category);

  const ordinalMatch = ORDINAL.exec(question);
  const ordinal = ordinalMatch?.[1] ? (ORDINALS[ordinalMatch[1].toLowerCase()] ?? null) : null;
  const followUp = ordinal !== null || (ANAPHORA.test(question) && queryTerms.length <= 2);

  if (queryTerms.length === 0 && !followUp && !aboutOwner) {
    return { kind: "off_topic", reason: "empty" };
  }

  return {
    kind: "candidate",
    cued: aboutOwner || categories.length > 0,
    aboutOwner,
    terms: queryTerms,
    categories,
    followUp,
    ordinal,
  };
}
