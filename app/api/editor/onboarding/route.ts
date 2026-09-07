/**
 * EDITOR ONBOARDING — the short brief a newly approved editor reads before
 * their first job, and the one write that clears the gate.
 *
 *   GET   /api/editor/onboarding — the steps + whether onboarding is complete.
 *   POST  /api/editor/onboarding — mark it complete.
 *   PATCH /api/editor/onboarding — put the PAGE away / bring it back (display only).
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
 *
 * ═══ PATCH IS A DISPLAY PREFERENCE AND MUST STAY ONE (2026-08-29) ══════════
 * Owner: *"After the editor completes the onboarding they should be able to
 * dismiss the page and it should disappear"*. It writes ONE nullable timestamp,
 * `EditorProfile.onboardingDismissedAt`, and GET hangs it on the finished
 * roadmap as `display.dismissed` — AFTER `buildEditorOnboardingRoadmap` has
 * run, so it cannot reach `pct`/`done`/`total`/`trail`/`nextStep`/`complete`.
 *
 * ⛔ IT GATES NOTHING. `claimEditRequest` and `getEditorWithdrawalSummary` call
 * `getEditorOnboardingRoadmap` directly, which never reads the column at all —
 * the attach lives HERE, in the one route the screens read, so a dismissal is
 * structurally incapable of changing what an editor may do. Reversible in both
 * directions (`{dismissed:false}` clears it), because a one-way door on a page
 * that reports live setup state is a support ticket.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireEditor, editorOnboardingBlocks } from "@/lib/editor/auth";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  completeEditorOnboarding,
  setEditorOnboardingDismissed,
} from "@/lib/editor/provisioning";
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
      select: {
        status: true,
        onboardingCompletedAt: true,
        onboardingDismissedAt: true,
      },
    }),
  ]);

  return NextResponse.json({
    // The roadmap WHOLE — steps / trail / pct / discord / complete. `complete`
    // is the roadmap's, i.e. the same fact `claimEditRequest` refuses on.
    ...roadmap,
    /**
     * The PAGE's display preference, hung on AFTER the build. See the PATCH
     * note in the docblock — never a step, never a gate.
     */
    display: { dismissed: profile?.onboardingDismissedAt != null },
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

/**
 * Put the onboarding PAGE away, or bring it back. Display only — see the
 * docblock. `allowIncompleteOnboarding` because bringing the page BACK must
 * work for an editor whose live setup has since regressed, which is exactly
 * the editor the gate would otherwise refuse.
 */
async function patchHandler(req: Request) {
  const { userId, error } = await requireEditor({
    allowIncompleteOnboarding: true,
  });
  if (error) return error;

  const body = (await req.json().catch(() => null)) as { dismissed?: unknown } | null;
  if (typeof body?.dismissed !== "boolean") {
    return NextResponse.json(
      { error: "dismissed must be a boolean" },
      { status: 400 },
    );
  }

  // ⚠️ THROUGH THE SINGLE WRITER, NOT prisma DIRECTLY.
  // `lib/editor/provisioning.ts` is the ONLY module allowed to write
  // `EditorProfile` (pinned by editor-profile-single-writer.test.ts and
  // admin-only-provisioning.test.ts) so that "can this grant editor status?"
  // is answerable from one file. A display stamp is no reason to widen that.
  //
  // `stamped` is false for an editor seated the old way, who has no profile row
  // — not an error: they have nothing to hide and nothing to bring back. It is
  // reported rather than dropped, because an unread write count is how a
  // silently-no-op write ships.
  const stamped = await setEditorOnboardingDismissed(userId, body.dismissed);

  return NextResponse.json({ ok: true, dismissed: body.dismissed, stamped });
}

export const GET = routeHandler("editor/onboarding GET", getHandler);
export const POST = routeHandler("editor/onboarding POST", postHandler);
export const PATCH = routeHandler("editor/onboarding PATCH", patchHandler);
