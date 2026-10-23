/**
 * GET /api/discord/auto-edit-gate — can THIS creator use auto-editing?
 *
 * The read-only surface of `lib/discord/auto-edit-gate.ts`, for any client that
 * needs to render the state of the toggle. Kept in its OWN namespace
 * (`/api/discord/...`, not `/api/editing/...`) so the auto-edit feature lane
 * can adopt it without a file collision.
 *
 * ═══ ALWAYS 200 (EXCEPT UNAUTHENTICATED) ═══════════════════════════════════
 * Every blocked outcome is a normal, expected state of the world — not linked,
 * not joined, Discord rate-limiting us — and each one has a sentence the
 * creator should read. A 4xx/5xx would make a fetch().then(r => r.json())
 * client throw and render nothing, which is exactly the silent no-op this
 * feature must not have. So the payload is the answer and the status is 200;
 * the caller branches on `allowed`, never on the status code.
 *
 * `Cache-Control: no-store` — the answer is per-user and changes the moment
 * they join. The stampede protection lives in lib/discord/membership.ts's
 * in-process TTL cache, NOT in an HTTP cache that a CDN could serve to the
 * wrong person.
 */
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { assertAutoEditingAllowed } from "@/lib/discord/auto-edit-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  const gate = await assertAutoEditingAllowed(userId as string);

  return NextResponse.json(gate, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
