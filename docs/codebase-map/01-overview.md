# 01 · Overview: skeleton and entry points

> Phase 1 of a read-only codebase map. Snapshot: `383be32` (`chore(release): v0.4.0`,
> 2026-10-08) on `main`. Phase 1 itself was read-only. Dependencies were installed
> later and every gate was run; see [03](03-conventions-and-risks.md).

## What this repository is

A Bun + Turborepo monorepo for **katbose.dev**, a personal portfolio. The only
runtime app is a data-driven Next.js site whose content lives in one JSON file,
[`portfolio.json`](../../apps/web/app/data/portfolio.json). A Mintlify site documents
the repository at `docs.katbose.dev`. Two further workspaces are reserved
placeholders. One version (`0.4.0`) covers the whole repository and is released by
release-please from Conventional Commits.

## Directory tree

The repository tracks 185 files. Build artifacts are gitignored and absent:
`node_modules/`, `.next/`, `.turbo/`, `.mint/`, and Playwright output.

```text
.
├── apps/
│   ├── web/                     Next.js portfolio → katbose.dev (Vercel), port 7000
│   │   ├── app/                 App Router
│   │   │   ├── page.tsx · layout.tsx · providers.tsx · globals.css · fonts.css
│   │   │   ├── [slug]/ blogs/ explore/ projects/     routes (see "Entry points")
│   │   │   ├── robots.ts · sitemap.ts                metadata routes
│   │   │   ├── components/      46 files: shells, client islands, sections/ (15), ui/ (3), essay/ (1)
│   │   │   └── data/            portfolio.json + 11 modules (schema, loaders, Markdown
│   │   │                        generator, routing helpers) + 10 colocated *.test.ts
│   │   ├── e2e/                 14 Playwright *.spec.ts + fixtures.ts
│   │   ├── scripts/             validate-content.ts (prebuild gate), bundle-report.ts (JS budgets)
│   │   ├── public/              images, og.png, self-hosted DM Sans woff2
│   │   ├── proxy.ts             Next 16 proxy (formerly "middleware")
│   │   └── next.config.ts · playwright.config.ts · bunfig.toml · postcss.config.mjs · tsconfig.json
│   ├── docs/                    Mintlify → docs.katbose.dev, port 7003: docs.json + 4 .mdx + style.css
│   ├── cms/                     placeholder (package.json + README), port 7001 reserved
│   └── dash/                    placeholder (package.json + README), port 7002 reserved
├── packages/typescript-config/  base.json + nextjs.json (shared tsconfig)
├── scripts/                     Node tooling: MCP mirror sync, dependency-override checks,
│                                release-note tooling (+ 2 node:test files)
├── patches/                     front-matter@4.0.2.patch (Bun patchedDependencies)
├── .github/                     6 workflows, renovate-config.json5, community docs
├── .kiro/ .claude/ .codex/ .vscode/ .zed/ .mcp.json opencode.json    agent/editor config
└── package.json · turbo.jsonc · biome.jsonc · lefthook.yml · commitlint.config.cjs
    release-please-config.json · .release-please-manifest.json · bun.lock
    README.md · ARCHITECTURE.md · CLAUDE.md · mille-v1-production-plan.md
```

## Tech stack

Every dependency version is pinned exactly.

| Layer | Technology | Evidence |
|---|---|---|
| Package manager / runtime | Bun 1.4.2; workspaces `apps/*`, `packages/*` | [package.json](../../package.json) `packageManager` |
| Task runner | Turborepo 2.11.5 | [turbo.jsonc](../../turbo.jsonc) |
| Language | TypeScript 7.0.2: `strict`, `moduleResolution: bundler`, `types: ["bun"]` | [base.json](../../packages/typescript-config/base.json) |
| Web framework | Next.js 16.4.0 App Router, Turbopack for dev and build; React 19.3.0 | [apps/web/package.json](../../apps/web/package.json) |
| Styling | Tailwind CSS 4.3.3 via `@tailwindcss/postcss`; `next-themes` 0.4.6 | [postcss.config.mjs](../../apps/web/postcss.config.mjs) |
| UI dependencies | lucide-react 1.49.0 (generic glyphs), react-icons 5.7.0 (brand marks), qrcode.react 4.2.0, react-github-calendar 5.0.9, @paper-design/shaders-react 0.0.81 (water shader) | apps/web/package.json |
| Content validation | zod 4.6.5, as a **devDependency** kept out of the client bundle | [validate-content.ts](../../apps/web/scripts/validate-content.ts) |
| Analytics | @vercel/analytics 2.0.1, mounted only when `VERCEL=1` | [layout.tsx](../../apps/web/app/layout.tsx) |
| Unit tests | `bun test`, with discovery scoped to `app/` | [bunfig.toml](../../apps/web/bunfig.toml) |
| E2E / visual tests | @playwright/test 1.63.0, run against a production build | [playwright.config.ts](../../apps/web/playwright.config.ts) |
| Lint + format | Biome 2.5.14, run once from the root (not a Turbo task) | [biome.jsonc](../../biome.jsonc) |
| Git hooks / commits | Lefthook 2.1.15; commitlint 21.2.3 (config-conventional) | [lefthook.yml](../../lefthook.yml) |
| Release | release-please: one root package, `vX.Y.Z` tags, changelog in `apps/docs/changelog.mdx` | [release-please-config.json](../../release-please-config.json) |
| Docs | Mintlify CLI `mint` 4.2.952 (Node ≥ 22), theme `willow` | [apps/docs/package.json](../../apps/docs/package.json) |
| Hosting | Vercel (web), Mintlify (docs) | [apps/README.md](../../apps/README.md) "Deployment boundaries" |
| Supply chain | Renovate, Socket, CodeQL, `bun audit`, root `overrides`, one patched dependency | `.github/workflows/`, package.json |

## Entry points

### Runtime: `apps/web`

| URL | File | Role |
|---|---|---|
| every request | [proxy.ts](../../apps/web/proxy.ts) | Rewrites `?format=markdown` on `/blogs/<slug>`, `/explore/<slug>`, or legacy `/<slug>` to the matching `…/markdown` handler; passes everything else through. The matcher skips `_next/`, `api/`, and any path containing a dot. |
| every page | [layout.tsx](../../apps/web/app/layout.tsx) | Metadata from `siteMeta.ts`, font preload, an inline script that copies `?theme=` into localStorage, `ThemeProvider`, and the analytics gate |
| `/` | [page.tsx](../../apps/web/app/page.tsx) | Server Component. `portfolio.sections` → `SectionRenderer`, wrapped in `PortfolioShell.client` (a client island that receives slots and pre-generated Markdown) |
| `/blogs`, `/explore` | `blogs/page.tsx`, `explore/page.tsx` | Post archives |
| `/blogs/<slug>`, `/explore/<slug>` | `…/[slug]/page.tsx` | Post pages |
| `/blogs/<slug>/markdown`, `/explore/<slug>/markdown` | `…/markdown/route.ts` | Route Handlers that return raw Markdown |
| `/<slug>` | `[slug]/page.tsx` | Legacy bare post URL |
| `/projects` | `projects/page.tsx` | Not described in the agent guide (traced in Phase 2) |
| `/robots.txt`, `/sitemap.xml` | `robots.ts`, `sitemap.ts` | Metadata routes |
| `/thoughts` | [next.config.ts](../../apps/web/next.config.ts) | Permanent redirect to `/explore` |

### Content

`portfolio.json` has four top-level keys:

- `meta`: `siteUrl`, `docsUrl`, `calendarUrl`, `email`
- `socials`
- `posts`: 4 entries
- `sections`: 13 entries, in render order: hero → experience → techStack → expandableCard → project → podcast → thoughts → blogs → education → github → publications → recommendations → contact

`app/data/portfolio.ts` loads the file with a type assertion and does not parse it at runtime.

### Build

`bun run build` → Turbo → the web `prebuild` script (`scripts/validate-content.ts`, a
zod check of `portfolio.json`) → `next build --turbopack`. The docs workspace has no
build script because Mintlify builds on its side; its gate is `validate`.

### Docs

[docs.json](../../apps/docs/docs.json) defines three navigation groups:

- Overview: `index`, `architecture`
- Guides: `local-development`
- Releases: `changelog`

### Tooling

Everything below lives in [scripts/](../../scripts):

- `sync-mcp.mjs` generates the MCP mirrors.
- `check-dependency-overrides.mjs`, `check-docs-frontmatter.mjs`, `check-braces-backport.mjs`, and `check-docs-browser.mjs` exercise Mintlify's overridden dependencies.
- `format-release-notes.mjs` and `check-release-publication.mjs` run in the release workflow.

## Commands

Run these from the repository root after `bun install`. The `lefthook` package's
postinstall step installs the git hooks unless `CI` is set.

| Command | What runs |
|---|---|
| `bun run dev` | Turbo `dev` (persistent, uncached): web `next dev --turbopack -p 7000` + docs `mint dev --port 7003` |
| `bun run build` | Turbo `build` (`dependsOn: ^build`, `env: VERCEL`, caches `.next/**` minus cache/dev); only web has a build |
| `bun run typecheck` | Turbo → web `tsc --noEmit` |
| `bun run test` | Turbo → web `bun test` (root `app/`, `*.test.ts`) |
| `bun run test:e2e` | Turbo → web `build`, then `playwright test --project=chromium` |
| `bun run validate` | Turbo → docs `mint validate` |
| `bun run start` | web `next start -p 7000` |
| `bun run lint` / `format` / `check` / `ci:biome` | Biome directly over the whole repository |
| `bun run mcp:sync` / `mcp:check` | `node scripts/sync-mcp.mjs [--check]` |
| `bun run check:overrides` / `check:frontmatter` / `check:braces` | Node checks of Mintlify's security overrides |

Some scripts exist only inside one workspace:

- **web:** `validate:content`; `bundle:report` (CI runs it with `--check`); `test:visual`, which runs locally only because its platform-specific baselines are gitignored.
- **docs:** `format`, `broken-links`, `a11y`.
- **Release tooling tests:** `node --test scripts/*.test.mjs`, run by `release.yml`.

CI (`ci.yml`) runs two jobs on ubuntu with Bun 1.4.2:

- **verify:** frozen install → `biome ci` → … → `bun audit` → `mcp:check` → typecheck → `bun test --coverage` → build → Playwright Chromium install → `bundle:report --check` → `test:e2e`
- **docs** (Node 26): install → `validate` → `broken-links` → `a11y` → …

Phase 3 covers the full step list.

## Environment and configuration

No `.env*` files exist or are tracked; the pattern is gitignored. The site needs no
secrets to build or run. Site-level settings live in the content file under
`portfolio.json` → `meta`, and `app/data/siteMeta.ts` re-exports them.

| Variable | Read in | Effect |
|---|---|---|
| `VERCEL` | `layout.tsx:53`; `turbo.jsonc` build `env` | `"1"` mounts deferred Vercel Analytics; also part of the build cache key |
| `NODE_ENV` | `siteMeta.ts:29` | `development` → `DOCS_URL = http://localhost:7003` (inlined at build time) |
| `PLAYWRIGHT_PORT` | `playwright.config.ts:12` | E2E server port, default 7000 |
| `CI` | `playwright.config.ts:23-26`; lefthook postinstall | Forbids `.only`, sets 2 retries, 1 worker, and the GitHub reporter; skips hook install |
| `GH_REPO`, `GITHUB_REPOSITORY` | `scripts/check-release-publication.mjs:22`, `scripts/format-release-notes.mjs:111` | Target repository for release tooling |
| `PUPPETEER_EXECUTABLE_PATH` | `scripts/check-docs-browser.mjs` (comment) | Chrome path for the docs browser check |

CI secrets: `RENOVATE_TOKEN` (`renovate.yml`) and `SOCKET_CLI_API_TOKEN` (`socket.yml`).

Configuration files, grouped by concern:

- **Monorepo/tooling:** `package.json` (workspaces, `overrides`, `patchedDependencies`), `turbo.jsonc`, `biome.jsonc`, `lefthook.yml`, `commitlint.config.cjs`, `release-please-config.json`, `.release-please-manifest.json`, `bun.lock`, `patches/`
- **TypeScript:** `packages/typescript-config/{base,nextjs}.json` → `apps/web/tsconfig.json`, which also includes the generated `.next/types/**`
- **Web:** `next.config.ts`, `postcss.config.mjs`, `bunfig.toml`, `playwright.config.ts`
- **Docs:** `apps/docs/docs.json`, `apps/docs/style.css`
- **Agent/editor:** `.kiro/settings/mcp.json` is the source of truth for 9 MCP servers. The generated mirrors are `.mcp.json`, `opencode.json`, `.vscode/mcp.json`, `.codex/config.toml`, and `.zed/settings.json`; `mcp:sync` regenerates them, and `mcp:check` enforces them in pre-commit and CI. Also `.claude/settings.local.json`, `.vscode/settings.json`, `.vscode/extensions.json`.
- **GitHub:** 6 workflows (ci, codeql, deployment-label, release, renovate, socket), `renovate-config.json5`

## Phase 1 observations (leads for Phase 2)

1. **The post URL model may have drifted from the agent guide.** `CLAUDE.md` says
   posts render at `/<slug>`. `proxy.ts` calls `/<slug>` the *legacy* URL and resolves
   a canonical `/blogs/<slug>` or `/explore/<slug>` through `canonicalPostPath`.
2. **`/projects` exists** but `CLAUDE.md` does not document it.
3. **`meta.docsUrl`** exists and `siteMeta.ts` reads it, but `CLAUDE.md`'s `meta`
   field list omits it.
4. **Type assertion, not parsing.** `portfolio.ts` trusts the JSON's shape, so
   validity rests on the `prebuild` gate and the schema tests.
5. **`mille-v1-production-plan.md`** (86 KB, revised 2026-09-19) specifies an unbuilt
   "Mille" AI companion, Payload CMS, R2 media storage, and a RAG service. No code
   implements any of it. The plan treats Payload as decided, while
   `apps/cms/README.md` still lists Payload and Sanity as both under consideration.
6. **Small comment drift.** `lefthook.yml` says lefthook is pinned at 2.1.12 (the
   actual pin is 2.1.15). The header of `sync-mcp.mjs` says "all four mirrors" and
   then lists five.

## Running locally (verified 2026-11-30)

- `bun install --frozen-lockfile` installed 929 packages, and the lockfile stayed
  unchanged. The `lefthook` postinstall step installed the `pre-commit` and
  `commit-msg` hooks.
- Each workspace's `dev` script served HTTP 200. Web (:7000): `/`, `/blogs`,
  `/explore`, `/projects`, `/<slug>?format=markdown` (served as `text/markdown`
  through `proxy.ts`), and `/sitemap.xml`. Docs (:7003): `/`.
- **`next dev` rewrites a tracked file when it detects an AI agent.** Next 16.4.0
  runs `@vercel/detect-agent`, which looks for environment variables such as
  `AI_AGENT`, `CLAUDECODE`, and `CURSOR_AGENT`. If it finds one, it rewrites the
  managed `<!-- BEGIN:nextjs-agent-rules -->` block in `apps/web/AGENTS.md` (heading
  `#` → `##`) because the committed copy doesn't match Next's template.
  - Agent-driven dev runs therefore leave the working tree dirty. A human terminal
    leaves it clean.
  - In the same agent mode, a start can stop with exit code 1 to show a
    security-upgrade reminder; starting it again continues.
  - Launching without those variables avoids both. This is a risk to cover in Phase 3.
- On this machine, Node gets its own console window under Bun's
  `node_modules\.bin\*.exe` shims. Closing that window, or pressing Ctrl+C in it,
  stops the dev server.
- Both dev servers listen on all interfaces (`::`), not only on localhost.
- Behind a TLS-inspecting proxy, Bun and Node need the proxy's root CA:
  `bun install --cafile <pem>`, plus `NODE_EXTRA_CA_CERTS=<pem>` for Node processes
  such as `mint dev`. Don't disable certificate verification.

## Status

- **Done:** Phases 1–3 and a local dev-server run.
- **Verification:** results for every gate, with the commands adapted for this
  machine, are in [03-conventions-and-risks.md](03-conventions-and-risks.md).
- **Architecture:** data flow is in [02-architecture.md](02-architecture.md).
