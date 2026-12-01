import type { CompanionErrorCode } from "./stream";

/**
 * Controlled visitor-facing copy. Raw infrastructure errors never reach the
 * client; every non-answer outcome maps to one of these messages.
 */
export function companionCopy(shortName: string) {
  const unavailable = "Mille is resting right now. Please try again in a little while.";
  return {
    offTopic: `I only know about ${shortName}'s portfolio. Try asking about projects, experience, tech stack, writing, or background.`,
    unknown: `I couldn't find that in ${shortName}'s published portfolio.`,
    quotaReached: (limit: number) =>
      `I've answered my ${limit} questions for today. 🐾 Come back after 00:00 UTC.`,
    challengeRequired: "Quick check before I answer.",
    challengeFailed: "That check didn't go through. Please try again.",
    unavailable,
    invalidRequest: "That request couldn't be read.",
  };
}

export type CompanionCopy = ReturnType<typeof companionCopy>;

/** Message for an error code that the visitor can see. */
export function messageFor(
  code: CompanionErrorCode,
  copy: CompanionCopy,
  dailyLimit: number,
): string {
  switch (code) {
    case "OFF_TOPIC":
      return copy.offTopic;
    case "PORTFOLIO_UNKNOWN":
      return copy.unknown;
    case "QUOTA_REACHED":
      return copy.quotaReached(dailyLimit);
    case "CHALLENGE_REQUIRED":
      return copy.challengeRequired;
    case "CHALLENGE_FAILED":
      return copy.challengeFailed;
    case "INVALID_REQUEST":
      return copy.invalidRequest;
    case "RAG_UNAVAILABLE":
    case "PROVIDER_TIMEOUT":
    case "PROVIDER_ERROR":
    case "TEMPORARILY_UNAVAILABLE":
      return copy.unavailable;
  }
}
