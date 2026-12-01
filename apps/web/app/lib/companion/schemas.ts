import { z } from "zod";
import { LIMITS } from "./config";
import { normalizeQuestion } from "./text";

/**
 * The public ask request (plan §52, D-3). Strict: unknown fields are
 * rejected rather than ignored, so the contract cannot drift silently.
 */
export const AskRequestSchema = z.strictObject({
  question: z
    .string()
    .max(LIMITS.maxBodyBytes)
    .transform(normalizeQuestion)
    .pipe(z.string().min(1).max(LIMITS.maxQuestionChars)),
  contextToken: z.string().min(1).max(LIMITS.maxContextTokenChars).optional(),
  visitorId: z
    .string()
    .regex(/^[A-Za-z0-9]{16,64}$/)
    .optional(),
  turnstileToken: z.string().min(1).max(LIMITS.maxTurnstileTokenChars).optional(),
});

export type AskRequest = z.output<typeof AskRequestSchema>;
