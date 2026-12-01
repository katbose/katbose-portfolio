import { companionCopy } from "./copy";
import type { CompanionDeps } from "./deps";
import { isSecureRequest, jsonError, notFound, readCookie } from "./http";
import { identityCookieName, quotaKey, verifyIdentityCookie } from "./identity";
import { nextUtcMidnight } from "./time";

/**
 * `GET /api/companion/status`: quota state for the current browser. Read-only:
 * it never issues a cookie and never counts as a submission.
 */
export async function handleStatus(request: Request, deps: CompanionDeps): Promise<Response> {
  const { config } = deps;
  if (!config.enabled) return notFound();
  if (request.method !== "GET") {
    return jsonError(405, "INVALID_REQUEST", companionCopy(deps.owner.shortName).invalidRequest, {
      Allow: "GET",
    });
  }

  const now = deps.now();
  const cookie = readCookie(request, identityCookieName(isSecureRequest(request)));
  const verified = cookie
    ? verifyIdentityCookie(cookie, config.secrets, Math.floor(now.getTime() / 1000))
    : null;

  let remaining = config.dailyAnswerLimit;
  if (verified && deps.available) {
    try {
      const used = await deps.store.used(quotaKey(verified.id, config.secrets.current), now);
      remaining = Math.max(0, config.dailyAnswerLimit - used);
    } catch {
      // Report the full allowance; the ask endpoint fails closed on its own.
    }
  }

  return Response.json(
    {
      enabled: true,
      available: deps.available,
      identified: verified !== null,
      limit: config.dailyAnswerLimit,
      remaining,
      resetAt: nextUtcMidnight(now).toISOString(),
      // Public by design: the browser needs it to answer a challenge (D-11).
      challengeSiteKey: config.turnstile?.siteKey ?? null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
