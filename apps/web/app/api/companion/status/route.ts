import { getCompanionDeps } from "../../../lib/companion/runtime";
import { handleStatus } from "../../../lib/companion/status";

/** Thin adapter: behaviour lives in `app/lib/companion` (plan §2.1). */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET(request: Request): Promise<Response> {
  return handleStatus(request, getCompanionDeps());
}

// Exported so a POST answers 404 while the feature is off, not Next's 405.
export function POST(request: Request): Promise<Response> {
  return handleStatus(request, getCompanionDeps());
}
