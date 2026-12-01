import { handleAsk } from "../../../lib/companion/ask";
import { getCompanionDeps } from "../../../lib/companion/runtime";

/** Thin adapter: behaviour lives in `app/lib/companion` (plan §2.1). */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function POST(request: Request): Promise<Response> {
  return handleAsk(request, getCompanionDeps());
}

// Exported so a GET answers 404 while the feature is off, not Next's 405.
export function GET(request: Request): Promise<Response> {
  return handleAsk(request, getCompanionDeps());
}
