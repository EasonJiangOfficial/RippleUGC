/**
 * POST /api/va/warmup/[id]/complete — the acting VA marks a claimed task done
 * (CLAIMED → DONE, stamps completedAt + optional notes).
 *
 * Body: { notes?: string }. Double-scoped via requireVa: the task must belong
 * to a creator assigned to this VA, be CLAIMED, and be claimed by THIS VA. See
 * lib/va/warmup-actions.ts for the atomic guard. MONEY-FREE.
 *
 * QA (DONE → QA_PASSED / QA_FAILED) is a leader/owner action and is NOT exposed
 * here — that review UI is a follow-up.
 */
import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { completeWarmupTask } from "@/lib/va/warmup-actions";

/** Trim + bound the free-text note (defence at the boundary). */
function parseNotes(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, 2000);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  let notes: string | null = null;
  try {
    const body = await req.json();
    notes = parseNotes(body?.notes);
  } catch {
    // No/invalid body → notes stay null. Completing without a note is allowed.
  }

  const result = await completeWarmupTask(id, vaUserId, creatorIds, notes);
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
