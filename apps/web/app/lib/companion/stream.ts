/**
 * The stable NDJSON protocol between the companion API and its clients
 * (plan §47). Provider-specific streaming formats never reach the browser.
 */

export type CompanionStatus =
  | "answer"
  | "off_topic"
  | "portfolio_unknown"
  | "quota_reached"
  | "challenge_required"
  | "error";

export type CompanionErrorCode =
  | "INVALID_REQUEST"
  | "OFF_TOPIC"
  | "PORTFOLIO_UNKNOWN"
  | "QUOTA_REACHED"
  | "CHALLENGE_REQUIRED"
  | "CHALLENGE_FAILED"
  | "RAG_UNAVAILABLE"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_ERROR"
  | "TEMPORARILY_UNAVAILABLE";

export interface AnswerLink {
  label: string;
  href: string;
}

export type CompanionEvent =
  | { type: "start"; remaining: number }
  | { type: "delta"; text: string }
  | {
      type: "done";
      status: CompanionStatus;
      remaining: number;
      links: AnswerLink[];
      contextToken?: string;
      code?: CompanionErrorCode;
      message?: string;
    };

const encoder = new TextEncoder();

/** One NDJSON line. */
export function serializeEvent(event: CompanionEvent): string {
  return `${JSON.stringify(event)}\n`;
}

export function encodeEvent(event: CompanionEvent): Uint8Array {
  return encoder.encode(serializeEvent(event));
}

export const NDJSON_CONTENT_TYPE = "application/x-ndjson; charset=utf-8";
