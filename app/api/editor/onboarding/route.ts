/**
 * EDITOR ONBOARDING — the short brief a newly approved editor reads before
 * their first job, and the one write that clears the gate.
 *
 *   GET  /api/editor/onboarding — the steps + whether onboarding is complete.
 *   POST /api/editor/onboarding — mark it complete.
 *
 * ⚠️ `allowIncompleteOnboarding: true` IS LOAD-BEARING. `requireEditor` 403s an
 * APPROVED editor who has not finished onboarding, so without this flag the one
 * route an editor must call to CLEAR the gate would be refused by the gate.
 * This is the ONLY caller allowed to set it.
 *
 * ═══ ⚠️ GET NOW SERVES THE ROADMAP, NOT THE BRIEF (2026-08-27) ═════════════
 * The tombstone below ("NO PAYOUT STEP AND NO TAX STEP") described THIS BRANCH
 * BEFORE the Discord / PayPal / tax roadmap existed. It does now
 * (`lib/editor/onboarding-roadmap-shared.ts`), and `claimEditRequest`
 * (lib/editor/requests.ts) has been 403ing `NOT_ONBOARDED` against it for real
 * — while this route answered with the BRIEF, whose `{steps, complete}` shape
 * SATISFIED the client guard in `useEditorOnboardingRoadmap`. So
 * `app/editor/layout.tsx`'s workspace lock was silently gating on "did the
 * editor press a button", and an editor with no Discord reached every page,
 * pressed Claim, and was refused with nothing on screen explaining why. That is
 * exactly the trap `lib/editor/onboarding.ts`'s docblock says must not exist.
 *
 * GET therefore serves `getEditorOnboardingRoadmap` — the SAME function the
 * server-side claim gate reads, so the lock and the refusal can never disagree.
 *
 * ⚠️ POST IS UNCHANGED AND IS STILL LOAD-BEARING. `requireEditor()` (without
 * the flag) 403s an APPROVED editor whose `onboardingCompletedAt` is null, so
 * the brief's acknowledgement is still what opens every OTHER /api/editor
 * route — including the two the roadmap's own cards call. It is reported as
 * `acknowledged`, alongside (never instead of) the roadmap's `complete`.
 *
 * ⛔ Onboarding is still a read-and-confirm brief PLUS a roadmap, and nothing
 * in either may ever become a publish gate.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor, editorOnboardingBlocks } from "@/lib/editor/auth";
import { routeHandler } from "@/lib/api/json-boundary";
import { completeEditorOnboarding } from "@/lib/editor/provisioning";
import { getEditorOnboardingRoadmap } from "@/lib/editor/onboarding";

async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const [roadmap, profile] = await Promise.all([
    // NEVER THROWS on a Discord outage — `assertEditorPayoutAllowed` inside it
    // returns an `indeterminate` verdict, which the builder renders OPTIONAL.
    // Fail open on our infrastructure, closed only on a real answer about the
    // editor. See lib/editor/onboarding-roadmap-shared.ts's docblock.
    getEditorOnboardingRoadmap(userId),
    prisma.editorProfile.findUnique({
      where: { userId },
      select: { status: true, onboardingCompletedAt: true },
    }),
  ]);

  return NextResponse.json({
    // The roadmap WHOLE — steps / trail / pct / discord / complete. `complete`
    // is the roadmap's, i.e. the same fact `claimEditRequest` refuses on.
    ...roadmap,
    /**
     * The BRIEF's acknowledgement, kept as its own field rather than folded
     * into `complete`. TRUE means nothing is owed to the `requireEditor` gate.
     * An editor with NO profile — everyone seated before this table existed —
     * is acknowledged by definition; the predicate is the same one the gate
     * reads, never a second copy of it.
     */
    acknowledged: !editorOnboardingBlocks(profile),
    completedAt: profile?.onboardingCompletedAt ?? null,
    /** Null for an editor seated the old way; they have no application. */
    status: profile?.status ?? null,
  });
}

async function postHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const completedAt = await completeEditorOnboarding(userId);
  // `null` = no profile, or a profile that is not APPROVED. Neither is an
  // error: an editor seated the old way owes nothing and is already through
  // the gate, so the honest answer is "complete", not a 404.
  return NextResponse.json({ ok: true, complete: true, completedAt });
}

export const GET = routeHandler("editor/onboarding GET", getHandler);
export const POST = routeHandler("editor/onboarding POST", postHandler);
