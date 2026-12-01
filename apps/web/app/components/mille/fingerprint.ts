/**
 * A FingerprintJS OSS `visitorId` for recovering a cleared identity cookie
 * (plan §13, D-6, D-45). The library is a separate chunk, imported only after
 * the status endpoint reports no cookie, so ordinary page loads never fetch
 * it. Its usage statistics to FingerprintJS's servers are switched off, and
 * the id leaves the browser only with a question; the server keeps only an
 * HMAC of it. Never a security boundary: the global ceiling is.
 */

/** Mirrors `visitorId` in the server's request schema (asserted by the tests). */
export const VISITOR_ID = /^[A-Za-z0-9]{16,64}$/;

/** How long a question waits for the id before going without it. */
export const VISITOR_ID_WAIT_MS = 2000;

type Load = () => Promise<string>;

async function fingerprint(): Promise<string> {
  const FingerprintJS = await import("@fingerprintjs/fingerprintjs");
  const agent = await FingerprintJS.load({ monitoring: false });
  return (await agent.get()).visitorId;
}

/**
 * A memoised source: the library loads and runs at most once, and a caller
 * that cannot wait longer gets null while the work continues for later calls.
 */
export function visitorIdSource(load: Load = fingerprint) {
  let pending: Promise<string | null> | undefined;
  return (waitMs = VISITOR_ID_WAIT_MS): Promise<string | null> => {
    pending ??= load().then(
      (id) => (VISITOR_ID.test(id) ? id : null),
      () => null,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    return Promise.race([pending, late]).finally(() => clearTimeout(timer));
  };
}

export const visitorId = visitorIdSource();
