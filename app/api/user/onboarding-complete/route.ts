/**
 * PATCH /api/user/onboarding-complete — set the user's onboarding flag.
 *
 * THE single endpoint that ends onboarding, used by every path out of a flow:
 *   - AppLayout auto-completing new creators onto Auto Poster (no campaign wizard)
 *   - finishing/skipping the optional creator first-campaign wizard (Settings replay)
 *   - finishing the brand/community tour (lib/brand-tutorial-state.ts)
 *   - the "Skip" controls on brand/community (and optional creator replay)
 *   - the Settings "Replay Setup Guide" action (PATCH { completed: false })
 *
 * Auth: requires a session (401 otherwise). Idempotent: it writes a single
 * boolean on the User row, so repeated calls are safe — skipping or finishing
 * twice is a no-op. With no body (or invalid JSON) it defaults to marking
 * onboarding COMPLETE; `{ completed: false }` re-arms the tour for replay.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { editorOnlyOnboardingHome } from "@/lib/creator/onboarding-access";

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;
  // A newly granted seat can outrun JWT refresh. This creator-only flag must
  // never be changed for either editor role, even by a stale client callback.
  if (await editorOnlyOnboardingHome(userId as string)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // Support setting completed to false (for replaying the tutorial)
  let completed = true;
  try {
    const body = await req.json();
    if (typeof body.completed === "boolean") {
      completed = body.completed;
    }
  } catch {
    // No body or invalid JSON — default to marking as complete
  }

  try {
    await prisma.user.update({
      where: { id: userId as string },
      data: { onboardingCompleted: completed },
    });
  } catch (err) {
    // Explicit failure beats an opaque 500: the client-side tour helpers are
    // best-effort (they route home regardless), and AppLayout re-prompts the
    // tour on the next navigation if the flag never landed.
    console.error("[onboarding-complete] failed to persist flag:", err);
    return NextResponse.json(
      { error: "Failed to update onboarding status" },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true });
}
