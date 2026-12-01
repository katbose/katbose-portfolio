import type { CompanionErrorCode } from "./stream";

/** HTTP plumbing for the companion routes: checks that run before any work. */

const NO_STORE = "no-store";

export function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": NO_STORE, "Content-Type": "text/plain; charset=utf-8" },
  });
}

export function jsonError(
  status: number,
  code: CompanionErrorCode,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { status: "error", code, message },
    { status, headers: { "Cache-Control": NO_STORE, ...headers } },
  );
}

/**
 * Same-origin browser request (plan §53, D-4). Stops other sites from using
 * the endpoint as a free AI proxy through visitors' browsers. Non-browser
 * clients can forge both headers, which is why quota and the global ceiling
 * remain the real controls.
 */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") return false;
  // Not `request.url`: `next start` builds it from its own bind address
  // (`localhost` unless `-H` is given), so it misses the host the browser
  // actually addressed whenever that differs, e.g. 127.0.0.1 or behind a proxy.
  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host");
  if (!host) return false;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false;
  }
}

export function isJsonRequest(request: Request): boolean {
  return /^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "");
}

/**
 * The body as text, or null when it exceeds `maxBytes`. Enforced while
 * reading, so a missing or false `Content-Length` cannot bypass it.
 */
export async function readBodyLimited(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator !== -1 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

export function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:";
}
