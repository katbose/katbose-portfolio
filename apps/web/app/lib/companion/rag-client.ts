import { createHash } from "node:crypto";
import type { Category, KnowledgeChunk } from "./knowledge";
import { terms, uniqueTerms } from "./text";

/**
 * Retrieval boundary (plan §39–§40, design doc §5).
 *
 * `RagClient` is the contract the private `apps/rag` Worker will serve over
 * authenticated HTTP. `LocalRagClient` answers the same requests in-process
 * from the content file, with lexical scoring standing in for the planned
 * vector + full-text hybrid.
 */

export interface SearchRequest {
  query: string;
  /** Soft preference: matching chunks get a bonus but others still compete. */
  preferredCategories?: readonly Category[];
  /** Sources cited by the previous answer (follow-ups) or the profile. */
  preferredSourceIds?: readonly string[];
  limit: number;
}

export interface SearchMatch {
  sourceId: string;
  sourceType: string;
  category: Category;
  title: string;
  section: string;
  content: string;
  href: string;
  linkLabel: string;
  /** 0–1. */
  score: number;
}

export interface SearchResponse {
  matches: SearchMatch[];
  knowledgeVersion: number;
}

export interface RagClient {
  search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResponse>;
}

export const MAX_SEARCH_LIMIT = 8;

const K1 = 1.2;
const B = 0.75;
/** Titles and keywords count double: they say what a chunk is about. */
const TITLE_WEIGHT = 2;
const CATEGORY_BONUS = 0.15;
const PREFERRED_SOURCE_BONUS = 0.3;

interface IndexedChunk {
  chunk: KnowledgeChunk;
  frequencies: Map<string, number>;
  length: number;
}

function toMatch(chunk: KnowledgeChunk, score: number): SearchMatch {
  return {
    sourceId: chunk.id,
    sourceType: chunk.sourceType,
    category: chunk.category,
    title: chunk.title,
    section: chunk.section,
    content: chunk.content,
    href: chunk.href,
    linkLabel: chunk.linkLabel,
    score: Math.round(score * 1000) / 1000,
  };
}

export class LocalRagClient implements RagClient {
  readonly knowledgeVersion: number;
  readonly #docs: IndexedChunk[];
  readonly #documentFrequency = new Map<string, number>();
  readonly #averageLength: number;
  readonly #byId: Map<string, KnowledgeChunk>;
  readonly #exclude: ReadonlySet<string>;

  constructor(chunks: KnowledgeChunk[], exclude: ReadonlySet<string> = new Set()) {
    this.#exclude = exclude;
    this.#byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    this.#docs = chunks.map((chunk) => {
      const frequencies = new Map<string, number>();
      for (const term of terms(`${chunk.title} ${chunk.keywords}`)) {
        frequencies.set(term, (frequencies.get(term) ?? 0) + TITLE_WEIGHT);
      }
      for (const term of terms(chunk.content)) {
        frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
      }
      let length = 0;
      for (const count of frequencies.values()) length += count;
      return { chunk, frequencies, length };
    });
    for (const doc of this.#docs) {
      for (const term of doc.frequencies.keys()) {
        this.#documentFrequency.set(term, (this.#documentFrequency.get(term) ?? 0) + 1);
      }
    }
    this.#averageLength =
      this.#docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(1, this.#docs.length);
    this.knowledgeVersion = createHash("sha256")
      .update(JSON.stringify(chunks))
      .digest()
      .readUInt32BE(0);
  }

  #idf(term: string): number {
    const total = this.#docs.length;
    const containing = this.#documentFrequency.get(term) ?? 0;
    return Math.log(1 + (total - containing + 0.5) / (containing + 0.5));
  }

  async search(request: SearchRequest): Promise<SearchResponse> {
    const limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(request.limit)));
    const queryTerms = uniqueTerms(request.query, this.#exclude);
    const preferredIds = request.preferredSourceIds ?? [];

    if (queryTerms.length === 0) {
      // Nothing searchable ("tell me more about it"): the preferred sources are the answer.
      const matches = preferredIds
        .map((id) => this.#byId.get(id))
        .filter((chunk): chunk is KnowledgeChunk => chunk !== undefined)
        .slice(0, limit)
        .map((chunk) => toMatch(chunk, 1));
      return { matches, knowledgeVersion: this.knowledgeVersion };
    }

    const weights = queryTerms.map((term) => this.#idf(term));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const categories = new Set(request.preferredCategories ?? []);
    const preferred = new Set(preferredIds);

    const scored: { chunk: KnowledgeChunk; score: number }[] = [];
    for (const doc of this.#docs) {
      const norm = K1 * (1 - B + (B * doc.length) / this.#averageLength);
      let lexical = 0;
      queryTerms.forEach((term, i) => {
        const frequency = doc.frequencies.get(term);
        if (!frequency) return;
        lexical += ((weights[i] ?? 0) * (frequency * (K1 + 1))) / (frequency + norm) / (K1 + 1);
      });
      if (lexical === 0) continue;
      // Normalised by the weight of every query term, so terms the portfolio
      // never mentions pull the score down: that is how "unknown" is detected.
      let score = lexical / totalWeight;
      if (categories.has(doc.chunk.category)) score += CATEGORY_BONUS;
      if (preferred.has(doc.chunk.id)) score += PREFERRED_SOURCE_BONUS;
      scored.push({ chunk: doc.chunk, score: Math.min(1, score) });
    }

    scored.sort((a, b) => b.score - a.score);
    return {
      matches: scored.slice(0, limit).map(({ chunk, score }) => toMatch(chunk, score)),
      knowledgeVersion: this.knowledgeVersion,
    };
  }
}
