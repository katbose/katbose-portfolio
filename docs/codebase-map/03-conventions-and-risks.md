# 03 · Tests, conventions and risks

> Phase 3 of the codebase map. Snapshot `383be32` (v0.4.0). Every result below
> comes from a local run on 2026-11-30 unless marked *not run*. Where this
> machine needed an adapted command, the adaptation is described in
> [Environment notes](#environment-notes-this-machine).

## 1. How a change gets verified

### Gates, in the order a change meets them

| Stage | What runs | Defined in |
|---|---|---|
| Editor | Biome format-on-save. Import fixes are deliberately *not* applied on save, because they delete mid-edit imports. | `.vscode/settings.json` |
| `pre-commit` (Lefthook; skipped during merge and rebase) | 1. `bunx biome check --staged` (no auto-fix) → 2. `bun run typecheck` across the **whole** project → 3. `mcp:check`, only when `.kiro/settings/mcp.json` is staged | `lefthook.yml` |
| `commit-msg` | `commitlint` (config-conventional, unlimited body line length) | `commitlint.config.cjs` |
| CI `verify` job (ubuntu, Bun 1.4.2) | frozen install → `biome ci` → override compatibility checks → **`bun audit`** → `mcp:check` → typecheck → `bun test --coverage` (Codecov via OIDC) → build → Playwright Chromium install → bundle budgets → `test:e2e` | `ci.yml` |
| CI `docs` job (Node 26) | `bun run validate` (via Turbo) → `broken-links` → `a11y` → `mint format` drift check (excluding `changelog.mdx`) | `ci.yml` |
| CodeQL | JS/TS and Actions analysis, no build: push, PR, Mon 04:17 UTC | `codeql.yml` |
| Socket | dependency policy scan: push to `main`, Mon 04:43 UTC | `socket.yml` |
| Release | `node --test` of the release scripts → release-please → note formatting → stalled-publication check | `release.yml` |

### Local results

| Check | Result | Time |
|---|---|---|
| `biome ci` | ✅ 133 files clean | 2 s |
| `typecheck` (TypeScript 7 native `tsc --noEmit`) | ✅ | 2–5 s |
| `bun test` (`apps/web`) | ✅ **117 tests**, 10 files, all in `app/data/` | 1–4 s |
| `validate:content` (zod prebuild gate) | ✅ | 1 s |
| `build` (Turbopack) | ✅ 29 routes | 19–27 s |
| `bundle:report --check` | ✅ `/` **584.8 KB** of 585 KB · `/explore` 564.6 of 650 · `/[slug]` 559.3 of 650 | 2 s |
| `test:e2e` (Chromium project) | ✅ **61 passed, 1 skipped**, 62 total | 1.9 min |
| `validate` (`mint validate`) | ✅ | 138 s |
| `check:frontmatter`, `check:braces`, `check:overrides` | ✅ | 3–13 s |
| `mcp:check` | ✅ (one warning: Zed drops the `${VAR}` auth header) | 7 s |
| Release-script tests (`node --test`) | ✅ 13 / 13 | 1 s |
| **`bun audit`** | ❌ **37 advisories: 2 critical, 10 high, 21 moderate, 4 low** | 3 s |
| `test:visual`, `broken-links`, `a11y`, `mint format` | *not run* | — |

The one skipped e2e test, `count-up statistics`, skips itself because
`portfolio.json` has no project `stats`. The `CountUp` island is shipped but
currently untested end to end.

### What the tests cover, and what they don't

- **Covered well:** the content contract (27 schema tests, including invalid
  fixtures), Markdown generation (22 characterization tests), post routing and
  URLs, site metadata, menu data, and image-prop behaviour.
- **Browser behaviour:** 14 Playwright specs plus fixtures. They cover the
  server HTML and font preloads, both modes, theme first paint, the clock, the
  deferred calendar and images, essays under both collections, reduced motion,
  touch navigation, water-theme hydration, and a console-error filter.
- **Not covered by unit tests:** React components. Their behaviour is covered only
  by e2e.
- **Not covered in CI:** visual regression. Its baselines are gitignored and
  platform-specific, and it runs only via `bun run test:visual` locally.

## 2. Conventions

### Enforced by tooling

| Convention | Mechanism |
|---|---|
| Conventional Commits. `feat` → minor, `fix` → patch, `!` → major after 1.0. One repository-wide version, tags exactly `vX.Y.Z`. | commitlint plus release-please (`bump-minor-pre-major`, `include-component-in-tag: false`) |
| Formatting: 2 spaces, 100 columns, LF, double quotes, semicolons, trailing commas, sorted imports | Biome |
| Biome suppressions sit on the single line directly above the node, or Biome reports `suppressions/unused` | Biome |
| `noArrayIndexKey` is off on purpose: lists are static content in file order | `biome.jsonc` comment |
| Content is valid before a build | `prebuild` → `validate-content.ts` (zod) |
| Schema output is assignable to component props | compile-time `Assignable<Portfolio, PortfolioData>` in `portfolio.schema.ts` |
| `collapsedHeight` values exist in the CSS | allowlist in `portfolio.schema.ts` plus `@source inline(...)` in `globals.css` ("add to both or neither") |
| Icon names match the registry | `ICON_NAMES` plus a sync test |
| Client JS budgets | `bundle-report.ts --check` in CI |
| Generated MCP mirrors match `.kiro/settings/mcp.json` | `sync-mcp.mjs --check` in hook and CI |
| GitHub Actions are pinned by commit SHA | review convention, plus Renovate `pinDigests` |

### Conventions held by review only

- **Exact dependency pins** (no `^` or `~`), with `bun add --exact`. There is no
  lint for it, and the phantom `@base-ui/react` (risk R3) slips past it.
- **No content in components.** All copy lives in `portfolio.json`; components
  co-locate their `*Data` interfaces.
- **Client islands never import `portfolio`, `posts`, `siteMeta`, or
  `generateMarkdown`.** The server derives values and passes props or slots
  (`ARCHITECTURE.md`).
- **Heavy client dependencies sit behind `lazy()`** with an identical placeholder
  (`SiteMenu`, `QRDialog`, `GithubGraph`, the shader, analytics).
- **Long rationale comments** ("WHY THIS EXISTS") on any non-obvious decision.
- **Docs pages must be `.mdx`.** `apps/cms` and `apps/dash` stay empty until a
  framework is chosen.
- **Inconsistent:** the `.client.tsx` suffix marks only 8 of the 20 client
  modules (`Reveal.tsx`, `ThemeToggle.tsx`, `TechStackSection.tsx`, `ui/*` and
  others carry `"use client"` with no suffix). Don't rely on the suffix to spot
  a client boundary; check for the directive.

## 3. Circular dependencies

A session scan of `apps/web/app` and `proxy.ts` (71 files, 147 relative-import
edges) found **no runtime cycles**.

It found **7 type-only cycles**. All of them pass through
`data/portfolio.ts → (import type) components/sections/registry.tsx`, plus
`EducationSection ↔ StaticExperienceItem` (`import type EducationItem`).
TypeScript erases these, so they're harmless today. They do show the content
contract (`PortfolioData`, `Section`) living in the component layer, which any
future non-React consumer (a CMS, or Mille retrieval) will have to import from a
`.tsx` module. Moving those types into `app/data/` would break every cycle.

## 4. Risks and fragile areas, by priority

| # | Risk | Evidence | Suggested next step |
|---|---|---|---|
| **R1** | **Production runs `next@16.4.0`, which has 2 critical advisories (unauthenticated RCE in the image optimizer with SVGs; RCE in `use cache` with typed arrays) and a high Server Actions DoS.** The fix, Renovate PR #17 (`next` 16.4.5), has been **open and red since 2026-11-02**. | `bun audit`; PR #17's CI fails at `bun audit` with "28 vulnerabilities (10 high…)" left after the Next fix | Merge the Next security fix now. Fix or scope the gate (R2) in a separate change. |
| **R2** | **The `bun audit` gate is all-or-nothing.** Any advisory anywhere, including dev-only Mintlify toolchain deps (`hono`, `re2js`, `qs`, `ip-address`) or build-only `zod`, fails CI. A single-package security PR therefore can't go green, which is how R1 happened. `CONTRIBUTING.md` says findings "require remediation", but the gate blocks the remediation itself. | `ci.yml` "Dependency security audit"; PR #17 logs | Choose a policy: audit production deps of `apps/web` strictly and the docs toolchain with a documented exception list or severity floor; or keep the strict gate but land fixes together. |
| **R3** | **Phantom dependency.** `@base-ui/react` (site menu) is installed only as an auto-installed peer of `@mintlify/mdx`. The version isn't pinned by the web app. | `bun.lock:131,333` | Add `@base-ui/react` as an exact dependency of `@katbose/web`. |
| **R4** | **The homepage bundle had 0.2 KB of headroom** (584.8 of 585 KB) when this map was written. Any client-side byte added to `/` failed CI, and the Mille plan (rule 27) forbids raising the budget for Mille. **Update:** rendering the tech stack's panels on the server took `/` to 582.5 KB; Mille's always-loaded trigger then added 1.2 KB, leaving `/` at 583.7 KB (see `docs/mille` D-18); her once-a-session intro took it to 584.0 KB (D-41). | bundle report | Keep the remaining 1.0 KB of headroom in mind for any new client code on `/`, and track it in PRs. |
| **R5** | **The docs toolchain installs AI agent SDKs.** `@mintlify/cli` has optional deps `@openai/codex-sdk` (→ `@openai/codex` CLI) and `@anthropic-ai/claude-agent-sdk`, all in the root `node_modules`. Next 16.4's upgrade flow auto-detects that Codex CLI and offers to hand the upgrade to it. Observed here: a TTY-detected `next build` ran `npx --yes next@16.5.0-canary.73 upgrade --agent=security` and launched `codex app-server` (it exited immediately and changed no files). | `bun.lock` `@mintlify/cli` optionalDependencies; build logs | Run automation with `CI=1` or `TERM=dumb`. Consider `experimental.agentUpgrade` in `next.config.ts` (an owner decision). Consider giving the docs CLI its own install. Don't use a blanket `--omit optional`: it would also drop platform binaries (`@turbo/windows-64`, `@next/swc-*`). |
| **R6** | **`next dev` under an AI agent rewrites a tracked file.** Next detects agents (`AI_AGENT`, `CLAUDECODE`, `CODEX_*`, `CURSOR_*` and others) and rewrites the managed block in `apps/web/AGENTS.md`. The committed copy doesn't match Next 16.4's template (`#` vs `##` heading), so every agent dev run dirties the tree. In agent mode, a security nudge also stopped the first `next dev` with exit 1. | observed twice; `generate-agent-files.js` | Commit Next's current template block once, so `hasCurrentAgentRules` is true. |
| **R7** | **Turbo strict env mode strips undeclared variables.** `PLAYWRIGHT_PORT=7100 bun run test:e2e` from the root silently runs on 7000 (`CI` does pass). The variable works only via `bun --filter @katbose/web test:e2e` or in `apps/web` (as `ARCHITECTURE.md` shows). **Update:** the same mode dropped `MILLE_ENABLED` from `bun run build`, so a flag-on build rendered no cat; `turbo.jsonc` now declares it for `build` (`docs/mille` D-46). | probe of a real Turbo task: `CI=1` kept, `PLAYWRIGHT_PORT` → null; `turbo run build --dry-run=json` | Add `"passThroughEnv": ["PLAYWRIGHT_PORT"]` to `test:e2e` in `turbo.jsonc`. Declare every new build-time variable in the `build` task's `env`. |
| **R8** | **Four dead internal links on production:** `/contact` (the main CTA), `/resume`, `/experiences`, and `/#certifications`. | 404s against dev; commit `9ee6603` | Build the pages, or point the links at existing targets (`mailto:`, `/#experience`). |
| **R9** | **Agent-mode Markdown is incomplete by design.** It uses a fixed order and only the first section of each type. A second `project` or `expandableCard` silently disappears from agent mode. | `generateMarkdown.ts` | Iterate `sections` in order when the shape allows. Update the characterization tests in the same commit. |
| **R10** | **Content isn't sanitised.** `RichText` passes link targets into `href` unchecked, and inline URLs in strings aren't schema-validated. | `RichText.tsx:28` | Required before CMS or model-generated content (Mille §46, §59): an allowlist of `https:`, `mailto:` and root-relative links. |
| **R11** | **Security patches don't release.** Renovate commits as `chore(deps):`, which release-please never versions. Security fixes deploy (Vercel builds `main`) but get no tag or changelog version. `minimumReleaseAge: 7 days` also applies to vulnerability fixes. | `renovate-config.json5`, `release-please-config.json` | Use `fix(deps):` for `vulnerabilityAlerts`, and exempt them from the release-age delay. |
| **R12** | **Windows path-casing fragility.** If Node's `cwd` casing differs from the entry-script path (here `c:\users\…` vs `C:\Users\…`), Next loads two React copies and prerendering fails with `Cannot read properties of null (reading 'useContext')`. | reproduced here: `bun run build` ❌, `node <lowercase path>/next build` ✅ | Document it for Windows contributors. Launch from a correctly cased path. |

## 5. Documentation drift

| Where | Says | Actually |
|---|---|---|
| `CLAUDE.md` (posts section), `posts.ts`, and the `PostSchema` comment | Posts live at `/<slug>` | Canonical is `/explore/<slug>`; `/<slug>` is a 308 shim (`postRoutes.ts`) |
| `CLAUDE.md`, `apps/web/README.md`, `apps/README.md`, `next.config.ts`, `siteMeta.ts` | The Menu badge links to the docs via `DOCS_URL` | Nothing links to the docs; `DOCS_URL` is unused since `9ee6603` |
| `CLAUDE.md` `meta` list | `siteUrl, calendarUrl, email, featured?` | `docsUrl` is also required (schema) |
| `CLAUDE.md` page list | Lists no `/projects` | `/projects` exists (archive of `project` sections) |
| `CONTRIBUTING.md` "Dependencies" | Overrides pin react, sharp, qs, adm-zip, js-yaml | Also puppeteer, MCP SDK, axios, katex, postcss-selector-parser, braces |
| `lefthook.yml` comment | lefthook pinned at 2.1.12 | 2.1.15 |
| `scripts/sync-mcp.mjs` header | "All four mirrors" | Five mirrors (Zed added) |
| `apps/cms/README.md` vs `mille-v1-production-plan.md` | CMS undecided (Payload or Sanity) | The plan treats Payload on Vercel as locked |

## 6. Environment notes (this machine)

These came up only in one local Windows environment, behind a TLS-inspecting
proxy. They don't affect CI, but anyone automating on a similar machine needs
them:

1. **TLS inspection.** Bun and Node need the proxy's root CA:
   `bun install --cafile <pem>`, plus `NODE_EXTRA_CA_CERTS=<pem>`.
2. **`node.exe` gets its own console and a lowercased `cwd`.**
   - Its stdout can't be captured; a `--require` hook mirroring stdout to a file
     works around that.
   - The shell that started it can't stop it (`Access is denied`), so
     long-running Node servers have to be closed from their own console window.
   - To avoid R12, build with
     `node ..\..\node_modules\next\dist\bin\next build --turbopack` from a
     lowercase `cwd`.
   - For e2e, use a local Playwright config that wraps the repo config and
     starts `next start` the same way.
3. **Next's TTY detection.** Node always reports a TTY here, so Next 16.4's
   interactive security-upgrade menu appears in builds and dev servers.
   `TERM=dumb` (or `CI=1`) disables it (`canPromptForUpgrade`).

## 7. Recommended follow-ups

1. **R1:** merge the Next.js security upgrade (≥ 16.4.5), and zod ≥ 4.6.6, now.
2. **R2:** decide and document the audit-gate policy, so security PRs can land on
   their own.
3. **R3 and R7:** one small `chore` PR to declare `@base-ui/react` and pass
   `PLAYWRIGHT_PORT` through Turbo.
4. **R8:** ship `/contact` (or change the CTA) before more traffic goes to the
   homepage.
5. Refresh `CLAUDE.md` and the READMEs for the drift in §5. Agents follow
   `CLAUDE.md` literally, so its errors propagate into their changes.
