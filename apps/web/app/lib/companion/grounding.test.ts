import { expect, test } from "bun:test";
import { trustedLinks } from "./grounding";
import type { SearchMatch } from "./rag-client";

const fact = (href: string): SearchMatch => ({
  sourceId: href,
  sourceType: "project",
  category: "projects",
  title: "t",
  section: "s",
  content: "c",
  href,
  linkLabel: `label ${href}`,
  score: 1,
});

test("answer links are root-relative or https, never another site in disguise", () => {
  const links = trustedLinks(
    [
      "/projects",
      "//evil.example/",
      "/\\evil.example/",
      "javascript:alert(1)",
      "http://plain.example/",
      "https://ada.example/",
      "/projects",
    ].map(fact),
  );
  expect(links.map((link) => link.href)).toEqual(["/projects", "https://ada.example/"]);
});
