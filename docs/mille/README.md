# Mille v1 — local design pack

Design work for **Mille**, the portfolio-only AI companion specified in
[`mille-v1-production-plan.md`](../../mille-v1-production-plan.md) ("the plan").
This pack settles the plan's open decisions (§73) that can be settled without
cloud accounts. It also records where the plan and today's repository disagree,
and fixes the contracts that the first code in `apps/web` implements.

| Document | Covers (plan §) | Status |
|---|---|---|
| [decisions.md](decisions.md) | Every §73 item: decided here, proposed, or owner decision | Living record |
| [api-contract.md](api-contract.md) | §73.8 public API, §73.9 identity, §73.10 failures, §73.12 prompt, §73.13 caching, §73.14 logging | **Implemented** in `apps/web/app/lib/companion` and `app/api/companion` |
| [content-and-rag-model.md](content-and-rag-model.md) | §73.1 content model, §73.2 RAG tables, §73.3 chunking, §73.5 retrieval, §73.6 `apps/rag` API, §73.7 lifecycle, plus an evaluation set | Chunking, retrieval rules, and the evaluation set are **implemented** by the local retriever; the tables and `apps/rag` service are design only |
| [launch.md](launch.md) | §65 required tests, §67 security checklist, §73.19 acceptance gates, and the owner's steps to go live | Living checklist |

## What exists after this round

Plan Phase 3 ("Companion API") and Phase 4 (the UI) are implemented behind an
off-by-default flag. Every cloud service the plan names has an adapter here,
plus a local stand-in that is used until the service is configured:

| Plan component | Adapter for the service | Local stand-in (until configured) |
|---|---|---|
| Quota and abuse counters (§14–§18) | `UpstashQuotaStore`: Upstash Redis over REST, one atomic `EVAL` per operation (D-35) | `MemoryQuotaStore`, the same contract within one process |
| Retrieval (§39) | `LocalRagClient` over the committed `portfolio.json`: with no CMS, this is the production path (D-33, D-34) | — |
| Generation (§41) | `GatewayProvider`: AI Gateway's OpenAI-compatible streaming API, with gateway logging off per request (D-36) and first-turn answers cached at the gateway (D-38) | `LocalExtractiveProvider`: deterministic, quotes retrieved facts only |
| Bot challenge (§19) | Turnstile: server-side `siteverify`, and in the dialog an invisible widget that loads only after a challenge, then retries the question (D-11) | none: no challenge |
| Identity (§13) | Signed cookie; without one, the browser sends a FingerprintJS OSS `visitorId` from a lazily loaded chunk, with the library's usage reporting off (D-45) | the same: there is no external service |

Configuration is in [api-contract.md](api-contract.md#configuration). Turnstile's
verification has run against Cloudflare's real endpoint with its test keys
(D-51); Upstash and AI Gateway need accounts first, and the model awaits the
owner (D-23). [launch.md](launch.md) lists what remains before launch.

The flag is `MILLE_ENABLED`. While it's unset, both routes answer `404` and the
layout renders no cat. Even with the flag on, a Vercel production deployment
(`VERCEL_ENV=production`) refuses to serve until both Upstash and AI Gateway are
configured, so nothing half-built ships by accident. Static pages read the flag
when they are built, the API when it runs; on Vercel both come from the same
deployment environment.

### The UI (plan Phase 4)

Mille rests on the right edge of every page, a quarter of the way down, tucked
past the edge so that only her tail shows; it wiggles once every 5 s (§5.2,
§5.3). On a session's first page she comes out once, shortly after the page has
settled, and tucks herself away again (§5.1, D-41). A mouse on the tail brings
her out, and she stays while it rests there (§5.4); on touch screens the first
tap brings her out (§5.5). A click, a second tap, or Enter opens her dialog, and
keyboard focus alone brings her out. Once the visitor moves on or closes the
dialog, she lingers about 3 s, then tucks away (§9). Pointing at her narrows her
eyes; pressing her widens them (§6.1).

The dialog is a small card: 352 px wide, opening to the left of Mille on larger
screens, and floating 12 px inside the edges at the bottom of a phone (§10.1,
D-39). Esc, its close button, or a press anywhere outside it closes it (§10.3).
It offers three starter questions at a time drawn from the content, streamed
answers with trusted links, follow-ups, a tiny badge with the day's remaining
questions that explains itself on a tap (§10.2, D-43), controlled copy for every
refusal, and an invisible Turnstile check when the server asks for one. Today's
conversation survives a reload and is cleared at 00:00 UTC (§49). Her motion
scales with the visitor's attention (§7): full on the page, half with the dialog
open, 30% while answering, 15% while an answer is being read. Plan §51's
analytics events, never carrying the question, go to Vercel Web Analytics
(D-44).

| Part | What it is | Cost |
|---|---|---|
| `components/mille/MilleSlot.tsx` | Server component in the layout: the cat and her label as HTML | HTML only |
| `MilleMount.client.tsx` | The trigger: tucked and revealed states, the intro, and the dialog's loader | 1.5 KB on every route, shipped even while the flag is off |
| `MilleDialog.client.tsx`, `companion-client.ts`, `TurnstileChallenge.client.tsx` | Native modal `<dialog>`, NDJSON reader, conversation reducer, local history, challenge widget, analytics events | One 22.8 KB lazy chunk, held to 24 KB by the bundle report |
| `fingerprint.ts` | FingerprintJS OSS, only for a visitor without an identity cookie who opens the dialog (D-45) | Its own 33.7 KB lazy chunk, held to 36 KB |
| `MilleCat.tsx`, `MilleCat.module.css` | The character: one layered SVG, eight CSS-animated moods | 6.5 KB stylesheet (minified) |

`/` measures 584.0 KB with or without the flag, under its unchanged 585 KB
budget. The room came from rendering the tech stack's panels on the server
(584.8 → 582.5 KB, D-18).

**Character (D-32).** Mille is an original cat drawn for this site: a notched left
ear, an "M" tabby mark on her forehead, and a curled, light-tipped tail. Her moods
(idle, thinking, talking, happy, confused, puzzled, sorry, sleepy) follow the
conversation as plan §6.1 maps them (D-42), and each pose reads as a still image
when the visitor prefers reduced motion. The
approach, a small vector character whose state follows the app instead of an
animation runtime, follows the open-source Mochi companion in
[Kiro Crew](https://github.com/kirodotdev/KiroCrew) (Apache-2.0), which ships one
animated SVG per state; Mille goes one step lighter, with one layered SVG posed by
CSS. None of Mochi's artwork is used: Mochi is the Kiro brand's purple ghost, the
Apache licence grants no trademark rights (§6), and plan §9 requires an original
character.

## Plan versus repository

Plan rule 18 requires deviations to be marked before implementation. These are the
places where the plan, written against an earlier repo, no longer matches `main`,
and what this pack does about each.

| # | Plan says | Repository today | Resolution |
|---|---|---|---|
| P1 | Posts live at `/<slug>`, with `/thoughts` as the archive (§2.1) | Canonical posts live at `/explore/<slug>` (also `/blogs/<slug>`). `/<slug>` 308-redirects; `/thoughts` redirects to `/explore`. | Answer links use the existing helpers (`canonicalPostPath`, `sectionAnchorId`), never hand-built paths. |
| P2 | "Do not create … `/projects`, `/contact` …" (§2.1) | `/projects` already exists; the menu links to `/contact` (a 404, see codebase map R8) | No new routes are added. Links point only at routes that resolve. |
| P3 | `cms.katbose.dev` on Cloudflare Workers with Hyperdrive (§2.1 platform map) | The same plan's decision log and rule 22 say Payload runs on **Vercel** with a direct Neon connection | The decision log wins; §2.1's platform map is stale. |
| P4 | "Zod validate body" (§52) | `zod` is a devDependency, deliberately kept out of bundles | `zod` moves to `dependencies`, at 4.6.7 rather than 4.6.5 because it now parses untrusted input (D-31). Request validation runs server-side only, so client bundles are unchanged (verified with the bundle report). |
| P5 | Upstash, `apps/rag`, Gateway, and Turnstile wired in Phase 3 | No cloud accounts yet | The Upstash, AI Gateway, and Turnstile adapters exist and are selected by configuration; `apps/rag` is not needed without a CMS (D-34). Turnstile's verification has run against the real endpoint with Cloudflare's test keys (D-51); Upstash and AI Gateway have not run against their services yet. |
| P6 | Mille mounts from `layout.tsx` as a deferred island (§2.1); the existing `/` budget is unchanged (§62, rule 27) | `/` shipped **584.8 KB against a 585 KB budget**: 0.2 KB of headroom | **Resolved (D-18).** The tech stack's panels now render on the server (−2.3 KB), which pays for the 1.2 KB trigger. The budget is unchanged. |
| P8 | Rive owns the character, through `@rive-app/react-canvas` (§4, Phase 4) | No character rig exists, and the Rive runtime is far larger than the remaining headroom | An SVG and CSS character stands in (D-32). The moods are the plan's React states, so a Rive renderer can replace `MilleCat` without touching the dialog. |
| P9 | Payload CMS (`apps/cms`) owns content and feeds `apps/rag` (§2.1, D-28) | The owner does not want a CMS for now (2026-11-30) | Content stays in `portfolio.json`, and the in-process retriever over it stays the retrieval path (D-33). |
| P10 | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is the client-exposed site key (§69, illustrative) | The dialog already asks the status endpoint for its state on open | The site key is read server-side as `TURNSTILE_SITE_KEY` and returned by the status endpoint, so no `NEXT_PUBLIC_` variable is inlined into any bundle, and a deployment can change it without a rebuild. |
| P7 | "Bose" throughout | The content names the owner "Katabathuni Bose" | The scope guard derives owner names from `portfolio.json` (hero name and site host), never a hardcoded string. |

## How to try it locally

Set the flag before starting the web app (development or production build), then:

```powershell
# apps/web/.env.local  (gitignored by the root `.env*` rule)
MILLE_ENABLED=1
# Optional locally; required on any deployment. 32+ characters.
MILLE_HMAC_SECRET=<random 32+ characters>
```

```powershell
curl.exe -s http://localhost:7000/api/companion/status
curl.exe -s -X POST http://localhost:7000/api/companion/ask `
  -H "Content-Type: application/json" -H "Origin: http://localhost:7000" `
  -d '{\"question\":\"What technologies does Bose use?\"}'
```

The response is NDJSON (`start`, `delta`…, `done`). [api-contract.md](api-contract.md)
has the full contract.

## How it is verified

| Check | Command (from the repo root) | What it proves |
|---|---|---|
| Unit tests | `bun run test` (includes `apps/web/app/lib/companion/*.test.ts` and `apps/web/app/components/mille/*.test.ts`) | Request gate, quota reserve/commit/refund (including concurrency and client aborts), abuse controls and Turnstile, identity and context tokens, scope guard (including 13 injection attempts), prompt delimiting, retrieval over the real `portfolio.json` (including every starter question the UI suggests), and the browser side: NDJSON reading across chunk boundaries, the conversation reducer, the cat's moods, the FingerprintJS source (one load, time-boxed, ids matching the server's pattern), token-expiry retries, and aborts |
| Evaluation set | `bun --filter @katbose/web mille:eval` (add `--check` to fail on a miss) | The 37 questions in [content-and-rag-model.md §6](content-and-rag-model.md#6-evaluation-set-plan-phase-2-task-5) reach the expected outcome and top source |
| End to end | `bun run test:e2e` (`companion-api.spec.ts`, `mille-ui.spec.ts`) | With the flag unset at runtime, every companion route and method answers 404 and sets no cookie; the Playwright web server forces `MILLE_ENABLED` empty, so a local `.env.local` cannot change that result. The UI spec runs when the build included the cat (`MILLE_ENABLED=1 bun run build`), as CI now does in a second pass (D-47), and skips otherwise. It mocks the API and covers the tail, the once-a-session intro, the dialog's single lazy chunk, opening, the card's size and place on desktop and phones, streaming, links, follow-up tokens, the 3 → 2 → 1 → 0 countdown, refusals, failures in Mille's own words, the exhausted state, a press outside, the analytics events, Turnstile, history across a reload and a new day, Esc with focus return, and identity: a real FingerprintJS id without a cookie, nothing sent to FingerprintJS, and no library fetched with a cookie. |
| Bundles | `bun run build`, then `bun --filter @katbose/web bundle:report` | Every route stays within its budget with the flag on or off; Mille's dialog chunk within 24 KB and FingerprintJS within 36 KB; and no client chunk holds a secret setting's name or value, or the server's signing prefixes (D-49) |
| Visual | `bun run test:visual` (local only, like every baseline here) | On flag-on builds, Mille's own baselines: tucked, brought out, the dialog, an answer, and four moods, on desktop and phone (D-48); the generic page baselines mask her |
