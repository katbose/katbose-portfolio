import { randomUUID } from "node:crypto";
import type { PortfolioData } from "../../components/sections/registry";
import { portfolio } from "../../data/portfolio";
import { isServingAvailable, readCompanionConfig, usesLocalStandIns } from "./config";
import type { CompanionDeps } from "./deps";
import { buildKnowledge, ownerProfile } from "./knowledge";
import { LocalExtractiveProvider } from "./provider";
import { GatewayProvider } from "./provider-gateway";
import { MemoryQuotaStore } from "./quota";
import { UpstashQuotaStore } from "./quota-upstash";
import { LocalRagClient } from "./rag-client";
import { verifyTurnstile } from "./turnstile";

type Env = Record<string, string | undefined>;

/**
 * Wiring for the route handlers. Configured services replace the local
 * stand-ins one by one: Upstash for the quota store, AI Gateway for answers.
 * Retrieval runs in process over the committed content (D-34). Production
 * refuses to serve while either stand-in remains (D-30).
 */
export function createCompanionDeps(env: Env, content: PortfolioData = portfolio): CompanionDeps {
  const config = readCompanionConfig(env);
  const owner = ownerProfile(content);
  const turnstileSecret = config.turnstile?.secret;
  return {
    config,
    available: isServingAvailable(config, usesLocalStandIns(config)),
    owner,
    store: config.upstash ? new UpstashQuotaStore(config.upstash) : new MemoryQuotaStore(),
    rag: new LocalRagClient(buildKnowledge(content), owner.nameStems),
    provider: config.gateway ? new GatewayProvider(config.gateway) : new LocalExtractiveProvider(),
    verifyTurnstile: (token) =>
      turnstileSecret ? verifyTurnstile(token, turnstileSecret) : Promise.resolve(false),
    now: () => new Date(),
    log: (entry) => console.info(JSON.stringify(entry)),
    requestId: () => randomUUID(),
  };
}

let deps: CompanionDeps | undefined;

export function getCompanionDeps(): CompanionDeps {
  if (deps) return deps;
  deps = createCompanionDeps(process.env);
  const { config } = deps;
  if (config.enabled) {
    // Which adapters are live, never their credentials.
    console.info(
      JSON.stringify({
        event: "mille.config",
        available: deps.available,
        store: config.upstash ? "upstash" : "memory",
        provider: deps.provider.name,
        problems: config.problems,
      }),
    );
  }
  return deps;
}
