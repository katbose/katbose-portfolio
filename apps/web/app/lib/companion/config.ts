import { randomBytes } from "node:crypto";

/**
 * Mille's server configuration, read from the environment.
 *
 * Everything here is server-only; nothing may use the `NEXT_PUBLIC_` prefix.
 * Invalid values do not fall back silently: they are reported as `problems`,
 * and the runtime refuses to serve until they are fixed (fail closed).
 */

export interface Secrets {
  current: string;
  previous: string | null;
}

export interface CompanionConfig {
  enabled: boolean;
  dailyAnswerLimit: number;
  dailySubmissionLimit: number;
  globalDailyLimit: number;
  burstLimit: number;
  burstWindowSeconds: number;
  secrets: Secrets;
  /** The secret is a random per-process fallback (local development only). */
  ephemeralSecret: boolean;
  /** Cloudflare Turnstile; null means no session is ever challenged. */
  turnstile: { secret: string; siteKey: string } | null;
  /** Upstash Redis REST credentials; null keeps the in-memory quota store. */
  upstash: { url: string; token: string } | null;
  /** Cloudflare AI Gateway; null keeps the local extractive answerer. */
  gateway: { url: string; token: string; model: string } | null;
  /** Vercel's deployment environment, or null when not running on Vercel. */
  vercelEnv: string | null;
  problems: string[];
}

/** Request and answer limits. Changing these is a code review, not a deploy toggle. */
export const LIMITS = {
  maxQuestionChars: 500,
  maxBodyBytes: 4096,
  maxContextTokenChars: 1024,
  maxTurnstileTokenChars: 2048,
  cookieMaxAgeSeconds: 30 * 24 * 60 * 60,
  cookieRenewBelowSeconds: 15 * 24 * 60 * 60,
  burstLimit: 5,
  burstWindowSeconds: 60,
  maxLinks: 3,
  maxFacts: 4,
  maxContextSources: 6,
  retrievalLimit: 6,
  retrievalTimeoutMs: 3000,
  firstTokenTimeoutMs: 8000,
  totalAnswerTimeoutMs: 20000,
  answerThreshold: 0.35,
  minSecretLength: 32,
} as const;

let processSecret: string | undefined;

function ephemeralSecret(): string {
  processSecret ??= randomBytes(32).toString("base64url");
  return processSecret;
}

type Env = Record<string, string | undefined>;

/** The feature flag, shared by the API (at runtime) and the layout (at build time). */
export function isMilleEnabled(env: Env): boolean {
  return /^(1|true)$/i.test(env.MILLE_ENABLED?.trim() ?? "");
}

function readInt(
  env: Env,
  name: string,
  fallback: number,
  min: number,
  max: number,
  problems: string[],
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (Number.isInteger(value) && value >= min && value <= max) return value;
  problems.push(`${name} must be an integer from ${min} to ${max}`);
  return fallback;
}

export function readCompanionConfig(env: Env): CompanionConfig {
  const problems: string[] = [];
  const enabled = isMilleEnabled(env);
  const vercelEnv = env.VERCEL_ENV?.trim() || null;

  const dailyAnswerLimit = readInt(env, "MILLE_DAILY_AI_LIMIT", 3, 1, 50, problems);
  const dailySubmissionLimit = readInt(env, "MILLE_DAILY_SUBMISSION_LIMIT", 12, 1, 500, problems);
  const globalDailyLimit = readInt(env, "MILLE_GLOBAL_DAILY_LIMIT", 300, 1, 1_000_000, problems);
  if (dailySubmissionLimit < dailyAnswerLimit) {
    problems.push("MILLE_DAILY_SUBMISSION_LIMIT must be at least MILLE_DAILY_AI_LIMIT");
  }

  const secret = env.MILLE_HMAC_SECRET?.trim() || null;
  const previous = env.MILLE_HMAC_SECRET_PREVIOUS?.trim() || null;
  if (secret && secret.length < LIMITS.minSecretLength) {
    problems.push(`MILLE_HMAC_SECRET must be at least ${LIMITS.minSecretLength} characters`);
  }
  if (previous && previous.length < LIMITS.minSecretLength) {
    problems.push(
      `MILLE_HMAC_SECRET_PREVIOUS must be at least ${LIMITS.minSecretLength} characters`,
    );
  }
  if (!secret && vercelEnv) {
    problems.push("MILLE_HMAC_SECRET is required on Vercel deployments");
  }

  const upstash = readGroup(
    env,
    { url: "UPSTASH_REDIS_REST_URL", token: "UPSTASH_REDIS_REST_TOKEN" },
    problems,
  );
  const gateway = readGroup(
    env,
    {
      url: "CLOUDFLARE_AI_GATEWAY_URL",
      token: "CLOUDFLARE_AI_GATEWAY_TOKEN",
      model: "MILLE_AI_MODEL",
    },
    problems,
  );
  // A challenge the browser cannot render would lock suspicious visitors out.
  const turnstile = readGroup(
    env,
    { secret: "TURNSTILE_SECRET_KEY", siteKey: "TURNSTILE_SITE_KEY" },
    problems,
  );

  return {
    enabled,
    dailyAnswerLimit,
    dailySubmissionLimit,
    globalDailyLimit,
    burstLimit: LIMITS.burstLimit,
    burstWindowSeconds: LIMITS.burstWindowSeconds,
    secrets: { current: secret ?? ephemeralSecret(), previous },
    ephemeralSecret: !secret,
    turnstile,
    upstash,
    gateway,
    vercelEnv,
    problems,
  };
}

/**
 * Settings that only work together: all present, or none (the stand-in stays).
 * A partial group, or a `url` that is not HTTPS, is a problem rather than a
 * silent fallback.
 */
function readGroup<K extends string>(
  env: Env,
  names: Record<K, string>,
  problems: string[],
): Record<K, string> | null {
  const entries = Object.entries(names) as [K, string][];
  const values = entries.map(([field, name]) => [field, env[name]?.trim() ?? ""] as const);
  const set = values.filter(([, value]) => value !== "");
  if (set.length === 0) return null;
  const list = entries.map(([, name]) => name).join(", ");
  if (set.length < values.length) {
    problems.push(`${list} must be set together`);
    return null;
  }
  const group = Object.fromEntries(values) as Record<K, string>;
  const urlName = (names as Partial<Record<string, string>>).url;
  if (urlName && !/^https:\/\//i.test(env[urlName]?.trim() ?? "")) {
    problems.push(`${urlName} must be an https:// URL`);
    return null;
  }
  return group;
}

/**
 * Whether answers may be served at all.
 *
 * The local stand-ins (the in-memory quota store, which shares nothing across
 * serverless instances, and the extractive answerer) are for development and
 * tests. A production deployment must not serve with them, so an accidental
 * `MILLE_ENABLED=1` cannot ship a half-built feature. Retrieval over the
 * committed content is not a stand-in (D-34).
 */
export function isServingAvailable(config: CompanionConfig, usesLocalStandIns: boolean): boolean {
  if (!config.enabled || config.problems.length > 0) return false;
  return !(usesLocalStandIns && config.vercelEnv === "production");
}

/** True while the quota store or the answer provider is a local stand-in. */
export function usesLocalStandIns(config: CompanionConfig): boolean {
  return config.upstash === null || config.gateway === null;
}
