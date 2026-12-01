import type { PortfolioData, Section } from "../../components/sections/registry";
import type { Block } from "../../components/types";
import { CANONICAL_COLLECTION, canonicalPostPath } from "../../data/postRoutes";
import type { Post } from "../../data/posts";
import { sectionAnchorId } from "../../data/siteMenu";
import { plainText, rawTokens, slugify, stem, terms, wordCount } from "./text";

/**
 * Mille's knowledge universe: published portfolio content, chunked by meaning
 * (plan §33, design doc §3). Every chunk carries a trusted link target, so an
 * answer can only ever link to pages the content already points at (§46).
 *
 * Pure: it derives everything from the `PortfolioData` it is given. When the
 * content moves to Payload, `apps/rag` applies the same rules to published
 * documents.
 */

export type Category =
  | "profile"
  | "experience"
  | "skills"
  | "projects"
  | "writing"
  | "education"
  | "publications"
  | "podcast"
  | "recommendations"
  | "contact"
  | "open_source";

export interface KnowledgeChunk {
  id: string;
  sourceType: string;
  category: Category;
  title: string;
  section: string;
  /** Plain text given to the model and quoted by the extractive answerer. */
  content: string;
  /** Extra searchable vocabulary. Never shown to visitors or the model. */
  keywords: string;
  /** Trusted link target. */
  href: string;
  linkLabel: string;
}

export interface OwnerProfile {
  fullName: string;
  /** How the companion refers to the owner, e.g. "Bose". */
  shortName: string;
  siteHost: string;
  /** Stems that name the owner: scope cues, and never searched for. */
  nameStems: ReadonlySet<string>;
}

export const PROFILE_SOURCE_ID = "profile:hero";

/** Category vocabulary: searchable metadata, and the scope guard's topic cues. */
export const CATEGORY_KEYWORDS: Record<Category, string> = {
  profile: "about bio background introduction person",
  experience: "experience work job role company career employer professional position",
  skills: "skills technologies technology tech stack tools languages frameworks programming ai ml",
  projects: "projects built build building product platform",
  writing: "writing write essays blog posts articles",
  education: "education degree college university study school graduate bachelor",
  publications: "publications research paper published conference journal",
  podcast: "podcast podcasts episode interview appearances",
  recommendations: "recommendations recommended testimonial endorsement",
  contact: "contact email reach hire book call meeting calendar social",
  open_source: "github opensource repositories contributions",
};

const MAX_CHUNK_WORDS = 250;
const POST_MIN_WORDS = 120;
const POST_MAX_WORDS = 400;

function blocksToParagraphs(blocks: Block[]): string[] {
  return blocks.map((block) =>
    typeof block === "string" ? plainText(block) : block.list.map(plainText).join("; "),
  );
}

/** Groups paragraphs into runs of at most `maxWords`, overlapping by one paragraph. */
function windows(paragraphs: string[], maxWords: number): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let words = 0;
  for (const paragraph of paragraphs) {
    const size = wordCount(paragraph);
    if (current.length > 0 && words + size > maxWords) {
      groups.push(current);
      const overlap = current[current.length - 1] ?? "";
      current = [overlap];
      words = wordCount(overlap);
    }
    current.push(paragraph);
    words += size;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function anchor(type: Section["type"]): string {
  return `/#${sectionAnchorId(type)}`;
}

function youtubeId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1) || null;
    return parsed.searchParams.get("v");
  } catch {
    return null;
  }
}

function postChunks(post: Post): KnowledgeChunk[] {
  const units: { heading: string | null; paragraphs: string[] }[] = [];
  let current: { heading: string | null; paragraphs: string[] } = { heading: null, paragraphs: [] };
  for (const block of post.blocks) {
    if (block.type === "h2") {
      if (current.heading !== null || current.paragraphs.length > 0) units.push(current);
      current = { heading: plainText(block.text), paragraphs: [] };
    } else if (block.type === "p") {
      current.paragraphs.push(plainText(block.text));
    } else {
      current.paragraphs.push(block.items.map(plainText).join("; "));
    }
  }
  if (current.heading !== null || current.paragraphs.length > 0) units.push(current);

  // Merge short neighbours so a heading followed by one line is not a chunk.
  const merged: typeof units = [];
  for (const unit of units) {
    const previous = merged[merged.length - 1];
    const previousWords = previous ? wordCount(previous.paragraphs.join(" ")) : Infinity;
    if (previous && previousWords < POST_MIN_WORDS) {
      if (unit.heading) previous.paragraphs.push(`${unit.heading}:`);
      previous.paragraphs.push(...unit.paragraphs);
    } else {
      merged.push({ heading: unit.heading, paragraphs: [...unit.paragraphs] });
    }
  }

  const chunks: KnowledgeChunk[] = [];
  for (const unit of merged) {
    for (const group of windows(unit.paragraphs, POST_MAX_WORDS)) {
      const text = group.join(" ");
      chunks.push({
        id: `post:${post.slug}#${chunks.length + 1}`,
        sourceType: "post",
        category: "writing",
        title: post.title,
        section: unit.heading ?? post.kicker,
        // The heading leads into the first sentence rather than standing
        // alone, so a quoted sentence keeps its context.
        content: unit.heading ? `${unit.heading}: ${text}` : text,
        keywords: `${CATEGORY_KEYWORDS.writing} ${post.kicker} ${post.description}`,
        href: canonicalPostPath(post.slug),
        linkLabel: post.title,
      });
    }
  }
  return chunks;
}

function splitChunk(base: KnowledgeChunk, paragraphs: string[]): KnowledgeChunk[] {
  const groups = windows(paragraphs, MAX_CHUNK_WORDS);
  if (groups.length <= 1) return [{ ...base, content: paragraphs.join(" ") }];
  return groups.map((group, i) => ({
    ...base,
    id: `${base.id}#${i + 1}`,
    content: group.join(" "),
  }));
}

function sectionChunks(section: Section, data: PortfolioData): KnowledgeChunk[] {
  switch (section.type) {
    case "hero": {
      const { name, intro } = section.data;
      return [
        {
          id: PROFILE_SOURCE_ID,
          sourceType: "profile",
          category: "profile",
          title: name,
          section: "About",
          content: `${name}: ${intro.map(plainText).join(" ")}`,
          keywords: CATEGORY_KEYWORDS.profile,
          href: "/",
          linkLabel: name,
        },
      ];
    }
    case "experience": {
      const entries = [section.data.featured, ...section.data.previous];
      return entries.flatMap((entry) => {
        let lead = `${entry.role} at ${entry.name}`;
        if (entry.location) lead += `, ${entry.location}`;
        if (entry.dateRange) lead += ` (${entry.dateRange})`;
        return splitChunk(
          {
            id: `experience:${slugify(entry.name)}`,
            sourceType: "experience",
            category: "experience",
            title: entry.name,
            section: section.title,
            content: "",
            keywords: CATEGORY_KEYWORDS.experience,
            href: anchor("experience"),
            linkLabel: entry.name,
          },
          [`${lead}.`, ...blocksToParagraphs(entry.body)],
        );
      });
    }
    case "techStack": {
      const categories = section.data.categories;
      const line = (category: (typeof categories)[number]) =>
        `${category.name}: ${category.skills.map((skill) => skill.name).join(", ")}.`;
      const base = {
        sourceType: "skills",
        category: "skills" as const,
        section: section.title,
        href: anchor("techStack"),
        linkLabel: section.title,
      };
      return [
        // The overview carries the category vocabulary, so a broad question
        // ("what technologies…") lands on the whole stack, not one slice of it.
        {
          ...base,
          id: "skills:overview",
          title: section.title,
          content: categories.map(line).join(" "),
          keywords: CATEGORY_KEYWORDS.skills,
        },
        ...categories.map((category) => ({
          ...base,
          id: `skills:${slugify(category.name)}`,
          title: category.name,
          content: line(category),
          keywords: "skills",
        })),
      ];
    }
    case "expandableCard":
      return splitChunk(
        {
          id: `journey:${slugify(section.data.heading)}`,
          sourceType: "story",
          // Background narrative, not a role: it must not compete with
          // experience entries for "where does he work".
          category: "profile",
          title: section.data.heading,
          section: section.title,
          content: "",
          keywords: "journey story background",
          href: anchor("expandableCard"),
          linkLabel: section.data.heading,
        },
        [`${section.data.heading}.`, ...blocksToParagraphs(section.data.body)],
      );
    case "project": {
      const project = section.data;
      const lead = project.subtitle ? `${project.name}: ${project.subtitle}.` : `${project.name}.`;
      const stats = project.stats?.length
        ? [`Results: ${project.stats.map((stat) => `${stat.value} ${stat.label}`).join("; ")}.`]
        : [];
      return splitChunk(
        {
          id: `project:${slugify(project.name)}`,
          sourceType: "project",
          category: "projects",
          title: project.name,
          section: section.title,
          content: "",
          keywords: CATEGORY_KEYWORDS.projects,
          href: project.link ?? "/projects",
          linkLabel: project.name,
        },
        [lead, ...blocksToParagraphs(project.body), ...stats],
      );
    }
    case "podcast":
      return section.data.episodes.map((episode) => ({
        id: `podcast:${youtubeId(episode.url) ?? slugify(episode.title)}`,
        sourceType: "podcast",
        category: "podcast",
        title: episode.title,
        section: section.title,
        content: episode.description ? `${episode.title}: ${episode.description}` : episode.title,
        keywords: CATEGORY_KEYWORDS.podcast,
        href: episode.url,
        linkLabel: episode.title,
      }));
    case "education":
      return section.data.items.map((item) => ({
        id: `education:${slugify(item.title)}`,
        sourceType: "education",
        category: "education",
        title: item.title,
        section: section.title,
        content: [`${item.role}, ${item.title}.`, ...blocksToParagraphs(item.body)].join(" "),
        keywords: CATEGORY_KEYWORDS.education,
        href: anchor("education"),
        linkLabel: item.title,
      }));
    case "publications":
      return section.data.items.map((item) => ({
        id: `publication:${slugify(item.title)}`,
        sourceType: "publication",
        category: "publications",
        title: item.title,
        section: section.title,
        content: `${item.title}. Published in ${item.venue}. Authors: ${item.authors}. ${item.abstract}`,
        keywords: CATEGORY_KEYWORDS.publications,
        href: item.link,
        linkLabel: item.title,
      }));
    case "recommendations":
      return section.data.items.map((item) => ({
        id: `recommendation:${slugify(item.name)}`,
        sourceType: "recommendation",
        category: "recommendations",
        title: item.name,
        section: section.title,
        content: `${item.name} (${item.role}): ${item.quote.map(plainText).join(" ")}`,
        keywords: CATEGORY_KEYWORDS.recommendations,
        href: anchor("recommendations"),
        linkLabel: section.title,
      }));
    case "github":
      return [
        {
          id: `github:${slugify(section.data.username)}`,
          sourceType: "github",
          category: "open_source",
          title: "GitHub",
          section: section.title,
          content: `${section.title}: GitHub profile ${section.data.username}.`,
          keywords: CATEGORY_KEYWORDS.open_source,
          href: `https://github.com/${section.data.username}`,
          linkLabel: "GitHub",
        },
      ];
    case "contact": {
      const { meta, socials } = data;
      const socialText = socials.map((social) => social.label).join(", ");
      return [
        {
          id: "contact:main",
          sourceType: "contact",
          category: "contact",
          title: section.title,
          section: section.title,
          content: [
            `${section.data.heading}.`,
            plainText(section.data.subheading),
            `Email: ${meta.email}.`,
            "A meeting can be booked through the calendar link.",
            socialText ? `Also on ${socialText}.` : "",
          ]
            .filter(Boolean)
            .join(" "),
          keywords: CATEGORY_KEYWORDS.contact,
          href: anchor("contact"),
          linkLabel: section.title,
        },
      ];
    }
    case "blogs":
    case "thoughts":
      // These list `posts`; the posts themselves are chunked below.
      return [];
  }
}

function writingOverview(posts: Post[], data: PortfolioData): KnowledgeChunk {
  const archive = data.sections.find((section) => section.type === "thoughts");
  const newestFirst = [...posts].sort((a, b) => (a.date < b.date ? 1 : -1));
  // One sentence per post, so an answer can quote exactly the relevant ones.
  const sentences = newestFirst.map((post) => {
    const description = post.description.replace(/[.!?…\s]+$/, "");
    return `“${post.title}”: ${description}.`;
  });
  return {
    id: "posts:overview",
    sourceType: "posts",
    category: "writing",
    title: "Writing",
    section: archive?.title ?? "Writing",
    content: sentences.join(" "),
    keywords: CATEGORY_KEYWORDS.writing,
    href: `/${CANONICAL_COLLECTION}`,
    linkLabel: archive?.title ?? "Writing",
  };
}

export function buildKnowledge(data: PortfolioData): KnowledgeChunk[] {
  const chunks = data.sections.flatMap((section) => sectionChunks(section, data));
  if (data.posts.length > 0) {
    chunks.push(writingOverview(data.posts, data));
    chunks.push(...data.posts.flatMap(postChunks));
  }
  // Two sections of one type with the same name would otherwise share an id.
  const seen = new Map<string, number>();
  return chunks.map((chunk) => {
    const count = (seen.get(chunk.id) ?? 0) + 1;
    seen.set(chunk.id, count);
    return count === 1 ? chunk : { ...chunk, id: `${chunk.id}~${count}` };
  });
}

export function ownerProfile(data: PortfolioData): OwnerProfile {
  const hero = data.sections.find((section) => section.type === "hero");
  const fullName = hero?.type === "hero" ? hero.data.name : "";
  const siteHost = new URL(data.meta.siteUrl).hostname;
  const words = fullName.split(/\s+/).filter(Boolean);
  const stems = [...rawTokens(fullName), siteHost.split(".")[0] ?? ""].filter(Boolean).map(stem);
  return {
    fullName,
    shortName: words[words.length - 1] ?? siteHost,
    siteHost,
    nameStems: new Set(stems),
  };
}

/** Stems of every category's vocabulary, used to infer the topic of a question. */
export const CATEGORY_STEMS: ReadonlyMap<Category, ReadonlySet<string>> = new Map(
  (Object.entries(CATEGORY_KEYWORDS) as [Category, string][]).map(([category, words]) => [
    category,
    new Set(terms(words)),
  ]),
);
