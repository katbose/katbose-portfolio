# 02 · Architecture: core modules and data flow

> Phase 2 of the codebase map. Snapshot `383be32` (v0.4.0). Facts were traced from
> source and checked against a local production build (29 routes) and the running
> dev servers. The appendix lists file references for each claim.

## In one paragraph

This is a statically generated Next.js 16 App Router site with no database, no
API, and no background workers. Each build reads one committed JSON file,
[`portfolio.json`](../../apps/web/app/data/portfolio.json). Pages render on the
server at build time. The browser downloads only small client islands, and the
heavy ones are lazy-loaded. At request time the only code that runs is
`proxy.ts`, which rewrites `?format=markdown` requests, and Next's image
optimizer. Every other integration is a link, a third-party asset fetched by the
browser, or a separate deployment (the Mintlify docs).

## Data flow

```mermaid
flowchart LR
  subgraph build["Build time (bun run build)"]
    JSON[("portfolio.json<br/>meta · socials · posts · sections")]
    GATE["scripts/validate-content.ts<br/>zod PortfolioSchema (prebuild gate)"]
    PT["data/portfolio.ts<br/>typed assertion, no parsing"]
    SM["data/siteMeta.ts<br/>SITE_URL · OWNER_* · SITE_DESCRIPTION"]
    PO["data/posts.ts<br/>getPost · sortPosts"]
    PR["data/postRoutes.ts<br/>CANONICAL_COLLECTION = explore"]
    PH["data/postHelpers.ts<br/>postUrl · postToMarkdown · readingTime · chatGptUrl"]
    GM["data/generateMarkdown.ts<br/>agent-mode Markdown template"]
    REG["sections/registry.tsx<br/>Section union + SectionRenderer"]
    JSON --> GATE
    JSON --> PT
    PT --> SM & PO & REG
    PO --> PH
    PR --> PH
    PT --> GM
    PH --> GM
  end

  subgraph routes["Prerendered output (29 routes)"]
    HOME["/ (static)<br/>page.tsx: server sections + PortfolioShell island"]
    ARCH["/blogs · /explore (static)<br/>PostArchive"]
    PROJ["/projects (static)<br/>project sections"]
    POST["/blogs/:slug · /explore/:slug (SSG)<br/>PostPageView + canonical link"]
    MD["…/:slug/markdown (SSG route handlers)<br/>text/markdown"]
    LEG["/:slug (SSG)<br/>308 → /explore/:slug"]
    META["layout metadata · robots.txt · sitemap.xml"]
  end

  REG --> HOME
  GM -->|"string prop"| HOME
  PO --> ARCH & POST & MD & LEG
  PT --> PROJ
  SM --> META
  PR --> POST & LEG & META

  subgraph request["Request time"]
    PX["proxy.ts<br/>?format=markdown → …/markdown rewrite"]
    IMG["/_next/image optimizer"]
  end
  PX -.->|"rewrite"| MD

  subgraph browser["Browser-side integrations"]
    GH[("github-contributions-api.jogruber.de")]
    SI[("cdn.simpleicons.org")]
    YT[("img.youtube.com")]
    VA[("Vercel Analytics<br/>only when VERCEL=1")]
  end
  HOME -.->|"GithubGraph, lazy near viewport"| GH
  HOME -.->|"TechStack icons, near viewport"| SI
  IMG -.-> YT
  HOME -.-> VA
```

## Layers

| Layer | Location | Rules it follows |
|---|---|---|
| **Content** | `app/data/portfolio.json` | The only source of content. Its shape is the `PortfolioData` type in `sections/registry.tsx`; `portfolio.schema.ts` enforces it. |
| **Data modules** | `app/data/*.ts` (11) | Pure TypeScript with no React. They import the content only through `portfolio.ts`. `zod` is reached only from the schema test and `scripts/validate-content.ts`, so it never ships in a bundle. |
| **Server components** | `app/components/**` without `"use client"` | Sections, archives, the post view and `RichText` render on the server. Section components declare their own `*Data` interfaces, which the registry collects into the `Section` union. |
| **Client islands** | 19 `"use client"` files in `components/`, plus `app/providers.tsx` | They receive props or slots and never import content modules (rule from `ARCHITECTURE.md`). Heavy islands are behind `lazy()`: QR dialog, site-menu popup (`@base-ui/react`), GitHub calendar, water shader, animated theme toggler, analytics. |
| **UI primitives** | `components/ui/` | Ported from shadcn: `breadcrumb` (server), `dropdown-menu` and `animated-theme-toggler` (client). |
| **Routes** | `app/**/page.tsx`, `route.ts`, `robots.ts`, `sitemap.ts`, `proxy.ts` | Thin. Shared behaviour lives in `data/postRouteShared.ts` and `components/PostArchive.tsx`. |

### Homepage composition

[page.tsx](../../apps/web/app/page.tsx) is a Server Component that:

1. maps `portfolio.sections` through `SectionRenderer`, wrapping each section in a
   client `Reveal` that animates it in when it scrolls into view;
2. renders the navbar social links on the server;
3. computes `generateMarkdown(portfolio, MARKDOWN_TIME_TOKEN)` on the server;
4. passes all three into [PortfolioShell.client.tsx](../../apps/web/app/components/PortfolioShell.client.tsx)
   as `children`, `navigationLinks`, and a `markdownTemplate` string.

The shell owns the human/agent mode switch. Agent mode fills the time token once
using `stampMarkdown(formatLocalTime(tz))`. `LiveClock.client.tsx` holds the only
one-second timer on the page.

## Request-time behaviour

| Request | What happens | Code |
|---|---|---|
| Any page or post path | `proxy.ts` runs: matcher `/((?!_next/\|api/\|.*\\..*).*)`. Without `format=markdown` it calls `NextResponse.next()`. | [proxy.ts](../../apps/web/proxy.ts) |
| `/blogs/<slug>?format=markdown` | Rewritten to `/blogs/<slug>/markdown`, a prerendered route handler | proxy + `postRouteShared.postMarkdownResponse` |
| `/<slug>?format=markdown` (legacy) | Rewritten to the canonical `/explore/<slug>/markdown` on the same URL, with no redirect | `canonicalPostPath` |
| `/<slug>` (legacy) | 308 redirect to `/explore/<slug>`; slugs that aren't posts get 404 | [`[slug]/page.tsx`](../../apps/web/app/%5Bslug%5D/page.tsx) |
| `/thoughts` | Permanent redirect to `/explore` | `next.config.ts` |
| Images through `OptimizedImage` / `WaterImage` | Server-side `getImageProps`, then `/_next/image`. Remote hosts allowed: `cdn.simpleicons.org`, `img.youtube.com`. | `imageProps.server.ts`, `next.config.ts` |
| `api/*` | Excluded by the proxy matcher. **No API routes exist today.** | none |

Build output, verified locally:

- **Static (○):** `/`, `/_not-found`, `/blogs`, `/explore`, `/projects`, `/robots.txt`, `/sitemap.xml`
- **SSG (●, 4 each):** `/[slug]`, `/blogs/[slug]`, `/blogs/[slug]/markdown`, `/explore/[slug]`, `/explore/[slug]/markdown`
- **ƒ:** the Proxy

## Posts: one pool, two collections

- `posts[]` in the JSON is a single pool. Both `/blogs/<slug>` and `/explore/<slug>`
  serve every post, because `Post` has no collection field yet.
- `CANONICAL_COLLECTION = "explore"` in
  [postRoutes.ts](../../apps/web/app/data/postRoutes.ts) is the only switch. It drives
  the canonical `<link>`, the sitemap entries, the legacy redirect, the Markdown
  URL, and the "Ask ChatGPT" deep link.
- `/blogs` shows media cards and `/explore` a text list; both are built from
  [PostArchive.tsx](../../apps/web/app/components/PostArchive.tsx).

## Agent-facing outputs

| Output | Built by | Notes |
|---|---|---|
| Homepage agent mode, plus clipboard copy | `generateMarkdown` | Fixed section order (hero, featured, experience, card, project, podcast, education, publications, tech, recommendations, blogs, thoughts, contact), **not** the order of the `sections` array. Only the **first** section of each type is emitted. `github` is intentionally skipped (pinned by tests). |
| Post Markdown | `postToMarkdown` | `h2` blocks become `###` headings. Served at `…/markdown` and `?format=markdown`, and used by the copy button and reading-time estimate. |
| "Ask ChatGPT about this" | `chatGptUrl` | A `chatgpt.com/?q=` deep link pointing at the canonical Markdown URL |

## External integrations

| Integration | Direction | When | Config or secret |
|---|---|---|---|
| Vercel hosting and image optimizer | runtime | every request | none |
| `@vercel/analytics` | browser → Vercel | after mount, only when `process.env.VERCEL === "1"` at build | none |
| GitHub contributions (`react-github-calendar` → `github-contributions-api.jogruber.de/v4/`) | browser → third party | when the GitHub section comes within 400px of the viewport | username from JSON |
| Simple Icons CDN | browser → CDN | TechStack icons, once their section is visible | slugs from JSON |
| YouTube thumbnails (`img.youtube.com`) | optimizer → YouTube | podcast cards | URL from JSON |
| Wikimedia, company logos | browser → third party | raw `<img>` (deliberate) | URLs from JSON |
| cal.com, socials, ChatGPT | outbound links only | on click | URLs from JSON |
| Mintlify docs (`docs.katbose.dev`) | separate deployment | none. **No link from the site today** (see Findings) | `meta.docsUrl` |

## Storage, state, background work

- **Persistent storage:** none. There's no database, KV store, cookies, or server
  session.
- **Browser storage:** `localStorage.theme` from `next-themes`. An inline
  `<head>` script copies `?theme=light|dark` into it before first paint.
- **Queues, cron, workers:** none in the app. Scheduled work is GitHub Actions only:

  | Workflow | Trigger |
  |---|---|
  | Renovate | Mon, Wed, Fri at 06:30 UTC |
  | CodeQL | push, pull request, Mon 04:17 UTC |
  | Socket | push, Mon 04:43 UTC |
  | Release | push to `main` (release-please) |
  | Deployment label | Vercel production `deployment_status` |

## The docs app and other workspaces

- `apps/docs` is a separate Mintlify deployment configured by `docs.json`. It
  shares no code with `apps/web`.
- `apps/cms` and `apps/dash` contain only a manifest and a README.
- `packages/typescript-config` is the only shared package, and it is compile-time
  only.

## Findings from Phase 2

| # | Finding | Evidence | Impact |
|---|---|---|---|
| 1 | **Dead links on the live homepage and menu.** These return 404: `/contact` (the primary "Contact me" CTA and a menu entry), `/resume` (menu), and `/experiences` (the experience section's "View Experiences", which is also the component's default). `/#certifications` has no matching section. The first three are acknowledged in commit `9ee6603` as "wired ahead of pages"; `/experiences` isn't mentioned there. | `curl` against dev: 404 for all three; `portfolio.json` contact CTA; `ExperienceSection.tsx:98`; `siteMenu.ts` | Visitors hit 404s, and the main contact CTA is broken. |
| 2 | **`DOCS_URL` is dead code.** Nothing imports it. Commit `9ee6603` replaced the docs-badge "Menu" link with the site menu, but `CLAUDE.md`, `apps/web/README.md`, `apps/README.md` (port section), and the comments in `next.config.ts` and `siteMeta.ts` still describe a Menu badge that links to the docs. | grep `DOCS_URL`; `git log -S DOCS_URL` | The docs site is unreachable from the portfolio, and the docs mislead contributors. |
| 3 | **Phantom dependency `@base-ui/react`.** `ui/dropdown-menu.tsx` imports it, but `apps/web/package.json` doesn't declare it. It's installed only because Bun auto-installs the peer dependency of `@mintlify/mdx`, which `mint` pulls into the docs workspace. | `bun.lock` lines 131 and 333 | Changing or removing Mintlify would break the site menu. The version (1.8.0) isn't pinned by the web app, contradicting the repo's exact-pin rule. |
| 4 | **The content contract lives in the component layer.** `PortfolioData` and `Section` are defined in `components/sections/registry.tsx`, and `data/portfolio.ts` imports them as types. This creates 7 type-only import cycles (data → registry → sections → data) and no runtime cycles. | session cycle scan: 71 files, 147 edges | Harmless at runtime, but a CMS or Mille consumer of `PortfolioData` must import from a `.tsx` component module. |
| 5 | **Content is trusted, not sanitised.** `RichText` puts `[text](url)` targets into `href` unchecked, and the schema doesn't constrain inline URLs. React 19 blocks `javascript:` URLs. | `RichText.tsx:28` | Fine for a committed file. It must change before content comes from a CMS or a model (Mille plan §46 and §59). |
| 6 | **Markdown view drifts from page order.** `generateMarkdown` uses a fixed order and the first section of each type. A second `expandableCard` or `project` section would render on the page but be missing from agent mode. | `generateMarkdown.ts` `find()` | This is a latent correctness gap. The README and `CLAUDE.md` don't mention it. |
| 7 | **Stale "`/<slug>`" comments.** The comments in `portfolio.schema.ts` and `posts.ts` say posts live at `/<slug>`; the canonical path is `/explore/<slug>`. | `PostSchema.slug` comment, `Post.slug` comment | Misleads contributors (and agents following `CLAUDE.md`). |
| 8 | **Non-deterministic sitemap.** Static pages use `lastModified: new Date()`, so every build reports every page as modified. | `sitemap.ts` | Minor SEO noise. |

## Appendix · traced files

- **Data:** `portfolio.ts`, `portfolio.schema.ts`, `posts.ts`, `postRoutes.ts`,
  `postRouteShared.ts`, `postHelpers.ts`, `generateMarkdown.ts`, `localTime.ts`,
  `siteMenu.ts`, `siteMeta.ts`, `imageProps.server.ts`
- **Routes:** all 12 route files, plus `proxy.ts`, `layout.tsx`, `providers.tsx`
- **Components** (read fully): `registry.tsx`, `PortfolioShell.client.tsx`,
  `SiteMenu.client.tsx`, `SiteMenuPopup.client.tsx`, `GithubGraph.tsx`,
  `RichText.tsx`, `Analytics.client.tsx`, `OptimizedImage.tsx`, `WaterImage.tsx`,
  `SectionShell.tsx`, `types.ts`, `ThemeFromQuery.tsx`, `siteMenuTrigger.ts`
- **Components** (classified by import map and grep only): the remaining 33
