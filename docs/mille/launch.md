# Mille v1 — launch checklist

Everything Mille needs that can be built and verified without cloud accounts is
in place behind `MILLE_ENABLED`. This page lists what the owner still has to do
to go live, then how each of the plan's required tests (§65), security checks
(§67), and acceptance gates (§73.19) is met.

## 1. Steps to go live

1. **Model and AI Gateway (D-23, D-36).** Choose the model, create a gateway in
   Cloudflare, store the provider key in it (BYOK), and set
   `CLOUDFLARE_AI_GATEWAY_URL`, `CLOUDFLARE_AI_GATEWAY_TOKEN`, and
   `MILLE_AI_MODEL`. Gateway logging stays off per request.
2. **Upstash Redis (D-35).** Create a database near the Vercel functions and set
   `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
3. **Turnstile (D-11).** Create a widget for `katbose.dev` and set
   `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Production needs it.
4. **Secret.** Generate `MILLE_HMAC_SECRET`, at least 32 characters, for
   example with `bun -e "console.log(crypto.randomBytes(32).toString('base64url'))"`.
   It lives only in Vercel's environment.
5. **Preview first.** Set all of the above and `MILLE_ENABLED=1` for Preview,
   then redeploy: static pages read the flag when they are built (D-46).
6. **Smoke-test the preview,** as the local harness does against `next start`:
   - `GET /api/companion/status` reports `enabled`, `available`, 3 left, and a
     `challengeSiteKey`.
   - Three answers, then a fourth question gets `quota_reached`; off-topic and
     unknown questions spend nothing.
   - A sixth submission within a minute brings a Turnstile check, which the
     dialog passes before asking again.
   - The function logs hold one `mille.ask` line per question and no question
     or answer text.
   - Upstash holds only `mille:*` keys with hashed ids, expiring at 00:00 UTC.
   - AI Gateway shows the calls with logging off, and a repeated first question
     served from its cache (D-38).
7. **Privacy notice.** Mention the identity cookie, FingerprintJS for visitors
   without it (D-45), and the analytics events (D-44, which need Vercel Pro).
8. **Production.** Set the same variables for Production and redeploy. A
   production deployment refuses to serve until Upstash and AI Gateway are both
   configured (D-30), so a missing variable shows as a 503 rather than a
   half-working Mille.
9. **Withdrawing.** Unset `MILLE_ENABLED` and redeploy: the routes answer 404
   and the cat is not rendered.

CI's dependency audit currently fails on advisories in Next.js 16.4.0 and in
the docs tooling, none of them in Mille's code or its new dependency; merge the
pending Next.js upgrade first.

## 2. Required end-to-end tests (§65)

`mille-ui.spec.ts` runs against a flag-on build, locally and in CI (D-47).

| # | Plan test | Where |
|---|---|---|
| 1 | Mille lazy-loads after the page is usable | `mille-ui.spec.ts`: the dialog's single chunk downloads only once she is wanted; the intro waits for the page to settle. The bundle report caps both lazy chunks. |
| 2 | Tail becomes visible | "rests tucked past the right edge" |
| 3 | Tail wiggles on its interval | the same test reads the 5 s cycle |
| 4 | Desktop hover reveals her | "a mouse on her tail brings her out" |
| 5 | Mobile tap reveals her | "the first tap brings her out, the second opens her" |
| 6 | Click or tap opens the dialog | "opens from the cat …"; the phone test |
| 7 | A suggestion can be selected | "streams an answer …" and the phone test click a starter |
| 8 | A portfolio answer succeeds | "streams an answer …"; the real-server smoke harness |
| 9 | Off-topic is rejected | "shows a refusal …"; `scope.test.ts`; evaluation cases 30–34, 36–37 |
| 10 | Unknown does not hallucinate | evaluation cases 27–29; `ask.test.ts` (weak evidence never generated from, model refusals held back, D-37) |
| 11 | Quota goes 3 → 2 → 1 → 0 | "counts down 3, 2, 1, 0 …" |
| 12 | A fourth answer is blocked | the same test; `ask.test.ts`; the smoke harness's `quota_reached` |
| 13 | A failed provider request refunds | `ask.test.ts`: failure before text, timeout, retrieval failure |
| 14 | A reload keeps today's history | "keeps today's conversation through a reload" |
| 15 | A new UTC day clears it | "forgets a previous day's conversation" |
| 16 | A short follow-up resolves context | "streams an answer …" sends the context token; `knowledge.test.ts`; evaluation case 35 |
| 17 | An API error shows controlled UI | "a failed request ends in Mille's own words, ears lowered" |
| 18 | Exhausted quota yawns and settles | "rests when the day's questions are spent"; the `mille-mood-sleepy` baseline |
| 19 | Reduced motion works | "with reduced motion, nothing moves" |
| 20 | Keyboard navigation works | "the keyboard opens her directly"; "Escape closes it and returns focus to the cat" |
| 21 | The mobile dialog stays usable | "her dialog is a floating card that stays usable" |
| 22 | Drafts never reach answers | Not applicable: no CMS (D-33). Only committed `portfolio.json` content is indexed, and it has no drafts. |
| 23 | The private RAG endpoint rejects bad auth | Not applicable: no `apps/rag` (D-34) |
| 24 | Links come only from trusted metadata | `ask.test.ts` "links come only from retrieved metadata"; stored history drops untrusted links (`companion-client.test.ts`) |
| 25 | Concurrent requests cannot bypass the quota | `quota.contract.ts` for both stores; `ask.test.ts` "concurrent requests cannot exceed the daily quota" |

## 3. Security checklist (§67)

| Item | Status | Evidence |
|---|---|---|
| No provider key, Upstash credential, or HMAC secret in a browser bundle | Met | Every setting is server-only (no `NEXT_PUBLIC_`), and the bundle report fails on their names, values, or signing prefixes in any client chunk (D-49) |
| No Neon credentials in a bundle | Not applicable | No database (D-33) |
| Private RAG endpoint authenticated | Not applicable | Retrieval runs in-process (D-34) |
| Same-origin API checks | Met | D-4; `ask.test.ts`; the smoke harness's 403s |
| Turnstile verified on the server | Met | `turnstile.ts`; run against Cloudflare's endpoint with its test keys (D-51) |
| Body and question limits | Met | 4096-byte body, enforced while reading; 500-character question (D-3) |
| Signed context token | Met | `context-token.ts`, expiring at 00:00 UTC; a forged token gets 400 in the smoke harness |
| Atomic quota reservation | Met | One `EVAL` per operation on Upstash (D-35); the shared contract tests |
| A global safety ceiling | Met | `MILLE_GLOBAL_DAILY_LIMIT`, 300 answers a day by default (D-12) |
| Raw prompts not logged | Met | `cf-aig-collect-log: false` on every call (D-36); server logs carry no text |
| Draft isolation | Not applicable | No drafts (D-33) |
| Output as safe text, no `dangerouslySetInnerHTML` | Met | Answers render as React text; Biome's recommended rules forbid `dangerouslySetInnerHTML` |
| No model-generated links | Met | Links come from retrieved sources' metadata only |
| Hashed store keys | Met | D-8; the raw `visitorId` is never stored (D-6) |
| Admin route hardened | Not applicable | No admin or CMS |
| Retrieval limit enforced on the server | Met | `MAX_SEARCH_LIMIT` in `rag-client.ts` |

## 4. Acceptance gates (§73.19)

| Gate | Status |
|---|---|
| 1. Infrastructure | Vercel web exists. The CMS, `apps/rag`, Neon, and R2 are out of scope by the owner's decision (D-33, D-34). Upstash, AI Gateway, and Turnstile await accounts (steps 1–3). |
| 2. Content | Not applicable without a CMS: `portfolio.json` stays the source of truth. |
| 3. Retrieval | Met: the evaluation set passes 37 of 37 with the local retriever. |
| 4. Security | Met for quota concurrency, prompt injection (D-50), and §67 above; private RAG and draft leakage are not applicable. |
| 5. AI | Grounded answers, unknown handling, and failure refunds pass with the stand-ins and unit tests; with the real model, at step 6. |
| 6. Frontend | Met: desktop, phone, keyboard, and reduced motion in e2e; visual baselines for her states (D-48). |
| 7. Performance | Met: `/` at 584.0 of its unchanged 585 KB; the dialog at 22.8 of 24 KB; FingerprintJS at 33.7 of 36 KB. |
| 8. Production | Privacy, logging, spend ceilings, and UTC rollover are verified locally; monitoring (Vercel function logs, AI Gateway analytics) comes with step 6. |
