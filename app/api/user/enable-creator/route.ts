/**
 * Creator-account opt-in for brand-side humans (dual-account).
 *
 *   POST   /api/user/enable-creator  — flip the CALLER's `isCreatorEnabled` on.
 *   DELETE /api/user/enable-creator  — flip it back off (re-locks the creator
 *                                      surfaces; NEVER deletes any creator data).
 *
 * Security model — the whole point of this endpoint:
 *   - Auth REQUIRED (`requireSession` → 401 otherwise); prisma is never touched
 *     without a session.
 *   - The row written is ALWAYS the caller's own (`where: { id: userId }` from
 *     the SESSION). Any `userId`/`id` in the request body is IGNORED — a caller
 *     can only ever toggle THEIR OWN flag, never someone else's.
 *   - Idempotent: writing the same boolean twice is a harmless no-op.
 *   - Seeds NOTHING: `marketplaceSlug` and the rest of the creator profile stay
 *     null until the normal creator flow fills them in (backfill /
 *     lib/marketplace/slug.ts) — we don't duplicate that seeding here.
 *
 * The client should call `useSession().update()` right after a 200 so the JWT
 * `update` trigger (lib/auth.ts) re-reads the flag immediately, rather than
 * waiting for the ~5-min periodic role re-check.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";

/** Flip the flag on the caller's OWN row. Shared by POST (on) and DELETE (off). */
async function setCreatorEnabled(enabled: boolean): Promise<NextResponse> {
  const { userId, error } = await requireSession();
  if (error) return error;

  try {
    await prisma.user.update({
      // Session-derived id ONLY — a body-supplied id is never trusted here.
      where: { id: userId as string },
      data: { isCreatorEnabled: enabled },
    });
  } catch (err) {
    console.error("[enable-creator] failed to persist isCreatorEnabled:", err);
    return NextResponse.json(
      { error: "Failed to update creator account status" },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true, isCreatorEnabled: enabled });
}

/** Enable a creator account for the signed-in user. */
export async function POST(): Promise<NextResponse> {
  return setCreatorEnabled(true);
}

/**
 * Disable the creator account for the signed-in user. Re-locks the creator
 * surfaces (the middleware wall + editor/VA confinement re-apply once the JWT
 * refreshes) but leaves every creator-owned row (ConnectedAccount, Video,
 * ScheduledPost, BrandMembership, …) exactly as it was — turning the surface
 * back off must never be data-destructive.
 */
export async function DELETE(): Promise<NextResponse> {
  return setCreatorEnabled(false);
}
