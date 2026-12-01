/**
 * Server-side Cloudflare Turnstile verification (plan §19). Only sessions the
 * server considers suspicious are ever challenged.
 */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export async function verifyTurnstile(
  token: string,
  secret: string,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  try {
    const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body: new URLSearchParams({ secret, response: token }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return false;
    const result = (await response.json()) as { success?: unknown };
    return result.success === true;
  } catch {
    // An unreachable verifier must not wave a suspicious session through.
    return false;
  }
}
