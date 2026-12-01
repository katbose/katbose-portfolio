import { describe, expect, test } from "bun:test";
import { portfolio } from "../../data/portfolio";
import { canonicalPostPath } from "../../data/postRoutes";
import { buildKnowledge, ownerProfile, PROFILE_SOURCE_ID } from "./knowledge";
import { judgeEvidence, planRetrieval } from "./pipeline";
import { LocalRagClient } from "./rag-client";
import { classifyQuestion } from "./scope";
import { suggestedQuestions } from "./suggestions";
import { wordCount } from "./text";

/**
 * Expectations are derived from `portfolio.json`, never hardcoded: content is
 * the owner's to rewrite, so these assert behaviour, not biography. The fixed
 * question set lives in `scripts/mille-eval.ts`.
 */

const chunks = buildKnowledge(portfolio);
const owner = ownerProfile(portfolio);
const rag = new LocalRagClient(chunks, owner.nameStems);

async function ask(question: string) {
  const verdict = classifyQuestion(question, owner);
  if (verdict.kind !== "candidate") return { outcome: "off_topic" as const, facts: [] };
  const plan = planRetrieval(question, verdict, null);
  if (plan.kind !== "search") return { outcome: "off_topic" as const, facts: [] };
  const evidence = judgeEvidence((await rag.search(plan.request)).matches, verdict);
  return { outcome: evidence.kind, facts: evidence.kind === "answer" ? evidence.facts : [] };
}

describe("buildKnowledge", () => {
  test("gives every chunk a unique id, text, and a trusted link target", () => {
    expect(new Set(chunks.map((chunk) => chunk.id)).size).toBe(chunks.length);
    for (const chunk of chunks) {
      expect(chunk.content.trim().length).toBeGreaterThan(0);
      expect(chunk.href.startsWith("/") || chunk.href.startsWith("https://")).toBe(true);
    }
  });

  test("reduces inline markdown to plain text", () => {
    for (const chunk of chunks) {
      expect(chunk.content).not.toContain("**");
      expect(chunk.content).not.toMatch(/\]\([^)]*\)/);
    }
  });

  test("keeps chunks within the embedding-friendly size budget", () => {
    for (const chunk of chunks) expect(wordCount(chunk.content)).toBeLessThanOrEqual(600);
  });

  test("links every post at its canonical path", () => {
    for (const post of portfolio.posts) {
      expect(chunks.some((chunk) => chunk.href === canonicalPostPath(post.slug))).toBe(true);
    }
  });

  test("has a profile chunk naming the owner", () => {
    const profile = chunks.find((chunk) => chunk.id === PROFILE_SOURCE_ID);
    expect(profile?.content).toContain(owner.fullName);
  });
});

describe("local retrieval over the real content", () => {
  test("a question naming any listed skill is answered with evidence naming it", async () => {
    const stack = portfolio.sections.find((section) => section.type === "techStack");
    const skills =
      stack?.type === "techStack" ? stack.data.categories.flatMap((c) => c.skills) : [];
    for (const skill of skills) {
      const { outcome, facts } = await ask(`Does ${owner.shortName} use ${skill.name}?`);
      const named = facts[0]?.content.toLowerCase().includes(skill.name.toLowerCase()) ?? false;
      expect({ skill: skill.name, outcome, named }).toEqual({
        skill: skill.name,
        outcome: "answer",
        named: true,
      });
    }
  });

  test("a question naming a post finds that post", async () => {
    for (const post of portfolio.posts) {
      const { facts } = await ask(`What is the essay "${post.title}" about?`);
      expect(facts.some((fact) => fact.href === canonicalPostPath(post.slug))).toBe(true);
    }
  });

  test("a question naming a publication or a recommender finds it", async () => {
    for (const section of portfolio.sections) {
      if (section.type === "publications") {
        for (const item of section.data.items) {
          const { facts } = await ask(`Tell me about the paper ${item.title}`);
          expect(facts[0]?.title).toBe(item.title);
        }
      }
      if (section.type === "recommendations") {
        for (const item of section.data.items) {
          const { facts } = await ask(`What did ${item.name} say about ${owner.shortName}?`);
          expect(facts[0]?.title).toBe(item.name);
        }
      }
    }
  });

  test("every starter question the UI suggests is answerable", async () => {
    const suggestions = suggestedQuestions(portfolio, owner);
    expect(suggestions.length).toBeGreaterThan(0);
    for (const question of suggestions) {
      expect({ question, outcome: (await ask(question)).outcome }).toEqual({
        question,
        outcome: "answer",
      });
    }
  });

  test("the owner's name alone is answered from the profile", async () => {
    const { outcome, facts } = await ask(`Who is ${owner.fullName}?`);
    expect(outcome).toBe("answer");
    expect(facts[0]?.sourceId).toBe(PROFILE_SOURCE_ID);
  });

  test("questions the portfolio cannot answer find no evidence", async () => {
    for (const question of [
      `Does ${owner.shortName} own a submarine?`,
      `What is ${owner.shortName}'s favourite volcano?`,
    ]) {
      expect((await ask(question)).outcome).toBe("portfolio_unknown");
    }
  });

  test("an empty follow-up resolves to the sources it names", async () => {
    const ids = chunks.slice(0, 2).map((chunk) => chunk.id);
    const { matches } = await rag.search({
      query: "tell me more",
      preferredSourceIds: ids,
      limit: 4,
    });
    expect(matches.map((match) => match.sourceId)).toEqual(ids);
  });
});
