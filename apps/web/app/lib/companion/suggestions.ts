import type { PortfolioData } from "../../components/sections/registry";
import type { OwnerProfile } from "./knowledge";

/**
 * Starter questions for Mille's empty state, derived from which sections the
 * content actually has, so a suggestion never asks about something absent.
 * The dialog shows three at a time, rotating daily (`pickSuggestions`). Each
 * one must be answerable; `knowledge.test.ts` asks them all.
 */
export function suggestedQuestions(data: PortfolioData, owner: OwnerProfile): string[] {
  const has = (type: PortfolioData["sections"][number]["type"]) =>
    data.sections.some((section) => section.type === type);
  const name = owner.shortName;
  const candidates: [boolean, string][] = [
    [has("project"), `What has ${name} built?`],
    [has("techStack"), `What's in ${name}'s tech stack?`],
    [has("experience"), `Where does ${name} work?`],
    [data.posts.length > 0, `What does ${name} write about?`],
    [has("contact"), `How can I contact ${name}?`],
  ];
  return candidates.filter(([present]) => present).map(([, question]) => question);
}
