import type { CompanionConfig } from "./config";
import type { OwnerProfile } from "./knowledge";
import type { AIProvider } from "./provider";
import type { QuotaStore } from "./quota";
import type { RagClient } from "./rag-client";

/**
 * Everything the companion handlers depend on. Injected rather than imported,
 * so tests drive the real handlers with fakes and production swaps the local
 * stand-ins for Upstash, `apps/rag`, and AI Gateway without touching them.
 */
export interface CompanionDeps {
  config: CompanionConfig;
  /** False: refuse with 503 (misconfiguration, or local stand-ins in production). */
  available: boolean;
  store: QuotaStore;
  rag: RagClient;
  provider: AIProvider;
  owner: OwnerProfile;
  verifyTurnstile: (token: string) => Promise<boolean>;
  now: () => Date;
  /** Structured operational log; never receives question or answer text. */
  log: (entry: Record<string, unknown>) => void;
  requestId: () => string;
  /** Deadline overrides, for tests. Defaults come from `LIMITS`. */
  timeouts?: { retrievalMs?: number; firstTokenMs?: number; totalMs?: number };
}
