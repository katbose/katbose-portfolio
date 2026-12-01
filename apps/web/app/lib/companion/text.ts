/**
 * Text handling shared by the scope guard, the local retriever, and the
 * extractive answerer, so all three agree on what a "term" is.
 *
 * Deliberately small: a light English stemmer and a stopword list tuned for
 * questions about a person's work. It is a local stand-in for the hybrid
 * vector + full-text search planned for `apps/rag`, not a general NLP library.
 */

/**
 * NFKC, control and bidi-override characters removed (line breaks and tabs
 * become spaces), whitespace collapsed. Applied to every question before it is
 * validated, classified, searched, or placed into a prompt.
 */
export function normalizeQuestion(raw: string): string {
  let out = "";
  for (const char of raw.normalize("NFKC")) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13) {
      out += " ";
    } else if (
      code < 32 ||
      (code >= 127 && code < 160) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2028 && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      // Invisible or direction-changing characters carry no meaning in a
      // question and can hide text from a human reviewing logs or prompts.
    } else {
      out += char;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Multi-word names that should behave as one term. */
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bmachine[\s-]+learning\b/g, " ml "],
  [/\bartificial[\s-]+intelligence\b/g, " ai "],
  [/\bopen[\s-]+source\b/g, " opensource "],
  [/\bcurriculum[\s-]+vitae\b/g, " cv "],
];

/** Words, keeping technology names such as `next.js`, `c++`, and `c#` whole. */
const TOKEN = /[\p{L}\p{N}]+(?:\.[\p{L}\p{N}]+|[+#]+)*/gu;

const STOPWORDS = new Set(
  `a an the and or but nor of to in on at for with about from by as into onto over under than then so if
  is am are was were be been being do does did doing done has have had having
  what which who whom whose where when why how
  can could would should will shall may might must
  i me my mine myself you your yours yourself he him his himself she her hers herself
  they them their theirs it its itself we us our ours
  this that these those there here
  any some all much many more most very really just also please kindly
  tell know give say said get got use uses using used like
  anything something everything nothing one ones thing things
  hello hi hey hiya greetings thanks thank cheers ok okay yes no`.split(/\s+/),
);

/** Spelling variants and irregular forms, mapped to one stem. */
const IRREGULAR: Record<string, string> = {
  built: "build",
  wrote: "write",
  written: "write",
  studied: "study",
  taught: "teach",
  infrastructure: "infra",
  golang: "go",
  postgres: "postgresql",
  js: "javascript",
  ts: "typescript",
  nodejs: "node.js",
  nextjs: "next.js",
  recommendation: "recommend",
  recommendations: "recommend",
  publication: "publish",
  publications: "publish",
  published: "publish",
};

function undouble(word: string): string {
  return /([b-df-hj-np-tv-z])\1$/.test(word) && !/(ll|ss|zz)$/.test(word)
    ? word.slice(0, -1)
    : word;
}

/** A light suffix stripper: plurals, -ing, -ed, and a trailing silent e. */
export function stem(token: string): string {
  const irregular = IRREGULAR[token];
  if (irregular) return irregular;
  if (token.length <= 3 || !/^\p{L}+$/u.test(token)) return token;
  let word = token;
  if (word.endsWith("ies") && word.length > 4) word = `${word.slice(0, -3)}y`;
  else if (/(ches|shes|sses|xes|zes)$/.test(word)) word = word.slice(0, -2);
  else if (word.endsWith("s") && !/(ss|us|is)$/.test(word)) word = word.slice(0, -1);
  if (word.endsWith("ing") && word.length > 5) word = undouble(word.slice(0, -3));
  else if (word.endsWith("ed") && word.length > 4) word = undouble(word.slice(0, -2));
  if (word.endsWith("e") && word.length > 3) word = word.slice(0, -1);
  return word;
}

/** Lowercased surface tokens, possessives removed, phrases collapsed. */
export function rawTokens(text: string): string[] {
  let lower = text.toLowerCase().replace(/['’]s\b/g, "");
  for (const [pattern, replacement] of PHRASES) lower = lower.replace(pattern, replacement);
  return lower.match(TOKEN) ?? [];
}

/**
 * Searchable terms: stopwords dropped, stemmed, and any stem in `exclude`
 * removed. Duplicates are kept, so this also yields term frequencies.
 */
export function terms(text: string, exclude?: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const token of rawTokens(text)) {
    if (STOPWORDS.has(token)) continue;
    if (token.length < 2) continue;
    const stemmed = stem(token);
    if (exclude?.has(stemmed)) continue;
    out.push(stemmed);
  }
  return out;
}

export function uniqueTerms(text: string, exclude?: ReadonlySet<string>): string[] {
  return [...new Set(terms(text, exclude))];
}

/** Inline markdown (`**bold**`, `[text](url)`) reduced to its visible text. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** Lowercase, alphanumeric runs joined by hyphens, at most 48 characters. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
}
