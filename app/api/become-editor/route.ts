/**
 * SELF-SERVE EDITOR APPLICATION.
 *
 *   GET  /api/become-editor — the session user's own application state, the
 *        answers they already gave (so a re-apply is an EDIT, not a retype) and
 *        the account email the reply will go to.
 *   POST /api/become-editor — apply, WITH ANSWERS. Idempotent.
 *
 * ⚠️ THE PATH DELIBERATELY AVOIDS THE `/api/editor` PREFIX. middleware.ts gates
 * `pathname.startsWith("/api/editor")` as the editor workspace and 403s anyone
 * without an editor seat — which is EVERY applicant, by definition, since the
 * seat is only minted at approval. Anything under `/api/editor…` (including
 * `/api/editor-signup`, which matches that prefix as a string) would have been
 * unreachable by the exact population it exists for.
 *
 * ═══ THIS ROUTE GRANTS NOTHING ═════════════════════════════════════════════
 * It records an application. `lib/editor/provisioning.ts` — the only writer of
 * `EditorProfile` — creates it `PENDING` and mints no seat, so `requireEditor`
 * still refuses the applicant. A complete, impressive application is worth
 * exactly zero access until an admin approves it.
 *
 * ⚠️ IT DOES NOT COLLECT AN EMAIL, ON PURPOSE. Posting here requires a session,
 * so `User.email` is already on file and is already where every Ripple mail
 * goes. A second contact field could DISAGREE with it. GET returns the account
 * address so the FORM can show it and say so out loud, which answers the
 * complaint without creating a second source of truth.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { routeHandler } from "@/lib/api/json-boundary";
import { editorApplicationSchema } from "@/lib/editor/application";
import type { EditorApplicationAnswers } from "@/lib/editor/application";
import {
  applyToBecomeEditor,
  applicationStateFor,
} from "@/lib/editor/provisioning";
import { EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";

async function getHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const [profile, user] = await Promise.all([
    prisma.editorProfile.findUnique({
      where: { userId: userId! },
      select: {
        status: true,
        appliedAt: true,
        reviewNote: true,
        answers: true,
        onboardingCompletedAt: true,
      },
    }),
    prisma.user.findUnique({
      where: { id: userId! },
      select: { email: true },
    }),
  ]);

  return NextResponse.json({
    state: applicationStateFor(profile),
    appliedAt: profile?.appliedAt ?? null,
    /**
     * The reviewer's note, shown to a DECLINED applicant so a decline is a
     * sentence they can act on instead of a closed door with no reason.
     */
    reviewNote: profile?.reviewNote ?? null,
    onboardingCompletedAt: profile?.onboardingCompletedAt ?? null,
    /** Shown on the form as "we reply here". NOT an input. */
    accountEmail: user?.email ?? null,
    /**
     * ⚠️ OVER THE WIRE BECAUSE THE FORM CANNOT IMPORT IT. It lives in
     * lib/editor/capacity.ts, which pulls in Prisma, and
     * EditorApplicationForm is a client component. It is the `{max}` in
     * "application.capacity.help" — the number of jobs an editor may hold at
     * once, which is a different question from how many they can edit a week.
     */
    maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
    /**
     * The answers already on file, so a pending applicant fixing a broken
     * portfolio link starts from what they wrote rather than from an empty
     * form.
     */
    answers: (profile?.answers ?? null) as EditorApplicationAnswers | null,
  });
}

async function postHandler(req: Request) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // ⚠️ THE SERVER IS THE AUTHORITY. The form validates for UX — required
  // attributes, a `<select>` instead of free text — and NONE of that survives a
  // curl. Every bound is re-checked here, and `.strict()` refuses unknown keys
  // outright so nothing a client invents can reach the `Json` column.
  const parsed = editorApplicationSchema.safeParse(
    await req.json().catch(() => null),
  );
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return NextResponse.json(
      {
        error: first?.message ?? "Check your answers and try again.",
        field: first?.path.join(".") || undefined,
      },
      { status: 400 },
    );
  }

  const result = await applyToBecomeEditor({
    userId: userId!,
    answers: parsed.data,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  // A decision has already been taken on this account, so the answers were NOT
  // stored. Say so — the alternative is a 200 that quietly bins what the person
  // just typed. Nothing was created either way; the profile is still one row.
  if (!result.answersUpdated) {
    return NextResponse.json(
      {
        error:
          result.state === "approved"
            ? "You are already an approved Ripple editor, so this application cannot be changed."
            : "This application has already been reviewed, so it cannot be changed. Reply to any Ripple email and we will take a look.",
        state: result.state,
      },
      { status: 409 },
    );
  }

  return NextResponse.json({
    ok: true,
    state: result.state,
    created: result.created,
  });
}

export const GET = routeHandler("become-editor GET", getHandler);
export const POST = routeHandler("become-editor POST", postHandler);
