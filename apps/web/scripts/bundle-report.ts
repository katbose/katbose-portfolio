/**
 * Per-route client JavaScript report, with budgets.
 *
 * WHY THIS EXISTS
 * ---------------
 * Next.js 16 no longer prints "First Load JS" in the build table, so the cost of
 * a `"use client"` boundary is invisible unless you go looking for it. It was
 * worth looking: `/` was shipping 828 KB of raw JavaScript against 576 KB for
 * every other route, and inside that gap sat the entire contents of
 * `portfolio.json` — including essay bodies the homepage never renders.
 *
 * That is the kind of regression that arrives one innocent import at a time. So
 * this measures the real thing (the chunks each prerendered document actually
 * references) and fails when a route crosses its budget.
 *
 * HOW TO READ THE NUMBERS
 * -----------------------
 * Sizes are raw bytes on disk, not compressed transfer sizes. This conservative
 * metric includes preload and legacy references in HTML; modern browsers skip
 * nomodule scripts. It excludes later dynamic imports and HTML/RSC payloads;
 * the dynamic imports in `LAZY_BUDGETS` are measured on their own.
 * Keep this method stable when comparing with the recorded baseline.
 *
 * USAGE
 *   bun run bundle:report          # print the table
 *   bun run bundle:report --check  # also fail on an exceeded budget or on a
 *                                  # server-only string in a client chunk
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP_DIR = join(import.meta.dir, "..", ".next", "server", "app");
const NEXT_DIR = join(import.meta.dir, "..", ".next");

/**
 * Per-route ceilings for raw client JavaScript, in kilobytes.
 *
 * These are deliberately set a little above the measured baseline rather than at
 * some aspirational number: a budget that is already red teaches everyone to
 * ignore it. Ratchet them down as the server-first refactor lands.
 *
 * `/` moved from 580 to 585 when production builds moved to Turbopack. Its
 * runtime chunk is ~9.5 KB against the ~3.5 KB one it replaced, which took the
 * same homepage from 578.8 KB to 582.9 KB; the application chunks themselves
 * came out slightly smaller.
 */
const BUDGETS_KB: Record<string, number> = {
  "/": 585,
  "/explore": 650,
  "/[slug]": 650,
};

/** Prerendered documents worth tracking, mapped to their route names. */
const ROUTES: Record<string, string> = {
  "/": "index.html",
  "/explore": "explore.html",
  "/[slug]": "consumer-design.html",
};

/**
 * Code that downloads on intent rather than with any document, so no route
 * budget sees it. Each entry is found by a string only its chunk contains and
 * gets its own ceiling, again a little above the measured size.
 *
 * Mille's dialog (her plan §62 asks for a separately measured lazy budget)
 * measured 22.8 KB. `e2e/mille-ui.spec.ts` checks that revealing her downloads
 * exactly one chunk, so this one chunk is the whole cost. FingerprintJS (plan
 * §13) measured 33.7 KB; it downloads only for a visitor without an identity
 * cookie who opens the dialog.
 */
const LAZY_BUDGETS: { name: string; marker: string; budgetKb: number }[] = [
  { name: "Mille dialog", marker: '"mille-question"', budgetKb: 24 },
  { name: "FingerprintJS", marker: "npm-monitoring", budgetKb: 36 },
];
const CHUNKS_DIR = join(NEXT_DIR, "static", "chunks");

/**
 * Strings only server code may contain (Mille plan §67: no provider key,
 * Upstash credential, or HMAC secret in a browser bundle): the names of the
 * secret settings, and the prefixes the server signs cookies and follow-up
 * tokens under. One in a client chunk means server code was bundled for the
 * browser. When a secret's value is present in this environment, it is
 * searched for too, and reported by name only.
 */
const SERVER_ONLY_MARKERS = [
  "MILLE_HMAC_SECRET",
  "UPSTASH_REDIS_REST_TOKEN",
  "CLOUDFLARE_AI_GATEWAY_TOKEN",
  "TURNSTILE_SECRET_KEY",
  "mille-id.v1.",
  "mille-ctx.v1.",
];
const SECRET_SETTINGS = [
  "MILLE_HMAC_SECRET",
  "MILLE_HMAC_SECRET_PREVIOUS",
  "UPSTASH_REDIS_REST_TOKEN",
  "CLOUDFLARE_AI_GATEWAY_TOKEN",
  "TURNSTILE_SECRET_KEY",
];

interface RouteReport {
  route: string;
  chunks: number;
  bytes: number;
  budgetKb: number | undefined;
}

/**
 * Collect every `/_next/static/**.js` URL the document references and sum the
 * files on disk.
 *
 * Reading the emitted HTML rather than a build manifest is deliberate: it counts
 * the document's own references, including preload and legacy chunks, without
 * drifting from the shipped output. It is not a network-transfer measurement.
 */
function measure(htmlPath: string): { chunks: number; bytes: number } {
  const html = readFileSync(htmlPath, "utf8");
  const refs = new Set(html.match(/\/_next\/static\/[^"'\\)\s]+?\.js/g) ?? []);

  let bytes = 0;
  for (const ref of refs) {
    // "/_next/..." -> "<.next>/..."
    // Turbopack emits hashed chunk names, so decoding is normally a no-op. It
    // stays so a URL-encoded route segment such as [slug] still resolves.
    const file = join(NEXT_DIR, decodeURIComponent(ref.replace("/_next/", "")));
    // Missing chunks mean a stale/incomplete build, never a zero-byte saving.
    if (!existsSync(file)) throw new Error(`Referenced client chunk is missing: ${file}`);
    bytes += Bun.file(file).size;
  }

  return { chunks: refs.size, bytes };
}

const check = process.argv.includes("--check");

if (!existsSync(APP_DIR)) {
  console.error("  no build output found — run `bun run build` first");
  process.exit(1);
}

const reports: RouteReport[] = [];

for (const [route, file] of Object.entries(ROUTES)) {
  const htmlPath = join(APP_DIR, file);
  if (!existsSync(htmlPath)) {
    console.error(`  missing prerendered document for ${route} (${file})`);
    process.exit(1);
  }

  const { chunks, bytes } = measure(htmlPath);
  reports.push({ route, chunks, bytes, budgetKb: BUDGETS_KB[route] });
}

const kb = (bytes: number) => bytes / 1024;
const failures: string[] = [];

console.log("");
console.log("  route          chunks     raw JS     budget");
console.log("  ────────────────────────────────────────────────");

for (const { route, chunks, bytes, budgetKb } of reports) {
  const size = kb(bytes);
  const over = budgetKb !== undefined && size > budgetKb;
  if (over) failures.push(`${route}: ${size.toFixed(1)} KB exceeds ${budgetKb} KB`);

  console.log(
    [
      `  ${route.padEnd(14)}`,
      String(chunks).padStart(4),
      `${size.toFixed(1).padStart(9)} KB`,
      budgetKb === undefined ? "         —" : `${String(budgetKb).padStart(7)} KB`,
      over ? "  OVER" : "",
    ].join(" "),
  );
}

/**
 * The homepage premium over a comparable server-rendered route.
 *
 * This single number is the clearest measure of what the client boundary costs,
 * because both routes share the same framework baseline and layout.
 */
const home = reports.find((r) => r.route === "/");
const thoughts = reports.find((r) => r.route === "/explore");
if (home && thoughts) {
  const premium = kb(home.bytes - thoughts.bytes);
  console.log("  ────────────────────────────────────────────────");
  console.log(`  / carries ${premium.toFixed(1)} KB more than /explore`);
}
console.log("");

const chunks = [...new Bun.Glob("**/*.js").scanSync({ cwd: CHUNKS_DIR })].map((file) => {
  const path = join(CHUNKS_DIR, file);
  return { file, text: readFileSync(path, "utf8"), bytes: Bun.file(path).size };
});
console.log("  lazy chunk     chunks     raw JS     budget");
console.log("  ────────────────────────────────────────────────");
for (const { name, marker, budgetKb } of LAZY_BUDGETS) {
  const matching = chunks.filter((chunk) => chunk.text.includes(marker));
  const bytes = matching.reduce((sum, chunk) => sum + chunk.bytes, 0);
  // A renamed marker must not turn the budget into a silent pass.
  if (matching.length === 0)
    failures.push(`${name}: no chunk contains ${marker}; update its marker`);
  const size = kb(bytes);
  const over = size > budgetKb;
  if (over) failures.push(`${name}: ${size.toFixed(1)} KB exceeds ${budgetKb} KB`);
  console.log(
    [
      `  ${name.padEnd(14)}`,
      String(matching.length).padStart(4),
      `${size.toFixed(1).padStart(9)} KB`,
      `${String(budgetKb).padStart(7)} KB`,
      over ? "  OVER" : "",
    ].join(" "),
  );
}
console.log("");

const leaks: string[] = [];
for (const marker of SERVER_ONLY_MARKERS) {
  for (const chunk of chunks.filter((c) => c.text.includes(marker))) {
    leaks.push(`${chunk.file} contains ${marker}`);
  }
}
for (const name of SECRET_SETTINGS) {
  const value = process.env[name]?.trim();
  if (!value || value.length < 8) continue;
  for (const chunk of chunks.filter((c) => c.text.includes(value))) {
    leaks.push(`${chunk.file} contains the value of ${name}`);
  }
}
console.log(
  leaks.length === 0
    ? `  server-only strings in ${chunks.length} client chunks: none`
    : `  server-only strings in client chunks: ${leaks.length}`,
);
console.log("");
failures.push(...leaks);

if (check && failures.length > 0) {
  console.error("  client JavaScript checks failed:");
  for (const f of failures) console.error(`    ${f}`);
  console.error("");
  console.error("  For a budget, either justify the increase and raise the budget");
  console.error("  in scripts/bundle-report.ts, or move the new code behind a");
  console.error("  narrower client boundary. For a server-only string, keep the");
  console.error("  module that holds it out of every client component's imports.");
  console.error("");
  process.exit(1);
}
