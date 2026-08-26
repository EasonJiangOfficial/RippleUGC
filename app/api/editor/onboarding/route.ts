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
 * ⛔ NO PAYOUT STEP AND NO TAX STEP. There is no payout account and no tax form
 * on this branch. Onboarding here is a read-and-confirm brief, and nothing in
 * it may ever become a publish gate.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor, editorOnboardingBlocks } from "@/lib/editor/auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { EDITOR_ONBOARDING_STEPS } from "@/app/editor/onboarding/steps";
import { completeEditorOnboarding } from "@/lib/editor/provisioning";

async function getHandler() {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const profile = await prisma.editorProfile.findUnique({
    where: { userId },
    select: { status: true, onboardingCompletedAt: true },
  });

  return NextResponse.json({
    steps: EDITOR_ONBOARDING_STEPS,
    /**
     * TRUE means nothing is owed. An editor with NO profile — everyone seated
     * before this table existed — is complete by definition; the predicate is
     * the same one the gate reads, never a second copy of it.
     */
    complete: !editorOnboardingBlocks(profile),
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

export const GET = withJsonErrorBoundary("editor/onboarding GET", getHandler);
export const POST = withJsonErrorBoundary("editor/onboarding POST", postHandler);
