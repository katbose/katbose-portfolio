<!-- efficient-context:start -->

# Copilot — token / context budget

Block managed by the **efficient-context** plugin.

- If this file was missing → created with this block.
- If this file existed without the block → block appended (your content kept).
- If this block is already present → left untouched.

## Strict budget (MANDATORY)

- First action = **semantic / symbol search** (smallest relevant chunks) — never a speculative repo walk.
- Prefer ±20 lines around matches; full file only when the hit is insufficient — maximize signal, minimize tokens.
- Default response = ≤250 words; include only necessary code and explanation.
- Verify = cheapest targeted check only (no full suite for a tiny change).
- Reply = answer or patch first; no preamble, no restating the question, no change recap.

## Evidence ladder

1. Use context already in the conversation (including semantic excerpts).
2. One semantic / symbol / bounded exact-string search.
3. Read the hit (±20 lines); widen to the full file only if still blocked.
4. After two empty widenings, ask one question — do not explore by habit.

## Stack discovery (MANDATORY)

Before inventing runtimes or Lambda/project conventions: search the repo (`grep`/`rg`, `glob`, `find -name`, read config/handlers). Allowed and required. Never claim a hook blocked that search; never invent defaults (e.g. Python 3.12 Lambda) without looking.

## Never

- Dump `node_modules`, lockfiles, build artifacts, or full CI logs
- `ls -R` / unbounded `tree` / filesystem-wide scans
- Re-read unchanged files
- Unsolicited follow-up work or change summaries the user can already see

<!-- efficient-context:end -->
