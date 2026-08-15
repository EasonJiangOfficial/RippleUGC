/**
 * SELF-SERVE EDITOR SIGNUP — owner, 2026-08-11: *"they should be able to just
 * sign up to Ripple and then start editing… Right now just make them the editor
 * accounts so they can sign up and then I manually approve them."*
 *
 *   GET  /api/become-editor — the session user's own application state, the
 *        answers they already gave (so a re-apply is an EDIT, not a retype), and
 *        the two facts the form has to state honestly: the account email it will
 *        reply to, and the concurrency cap.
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
 * It records an application. `lib/editor/provisioning.ts` — still the only
 * writer of `EditorProfile` — creates it with `approvedAt: null`, which
 * `editRequestScopeWhere` and `editorsInScopeForRequest` both refuse. The admin
 * gate did not disappear; it moved from creation to approval. Collecting
 * ANSWERS changes nothing about that: a complete, impressive application is
 * still worth exactly zero access until an admin clicks Approve.
 *
 * ✅ THE DEFERRAL IS REVERSED (owner, 2026-08-15): *"for the application there
 * should be questions right now I just click the button and it just sends it, it
 * also doesnt collect my email or anything"*. The example-video submission the
 * 08-11 ruling put off ("I'll build that out later") is now the REQUIRED
 * `portfolioUrls` field.
 *
 * ⚠️ AND NO, IT STILL DOES NOT COLLECT AN EMAIL — ON PURPOSE. Posting here
 * requires a session, so `User.email` is already on file and is already the
 * address every Ripple mail (including the approval one, in
 * `app/api/admin/editors/route.ts`) goes to. A second contact field could
 * DISAGREE with it, and the day it did, the approval mail would land somewhere
 * nobody reads. GET returns the account address so the FORM can show it and say
 * so out loud, which answers the owner's complaint without creating a second
 * source of truth.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { registerSelfServeEditor } from "@/lib/editor/provisioning";
import { editorApplicationSchema } from "@/lib/editor/application";
import type { EditorApplicationAnswers } from "@/lib/editor/application";
// The ONE definition of the concurrency cap. It is imported HERE, on the
// server, and handed to the form over the wire — `lib/editor/capacity.ts` pulls
// in Prisma, so a client component may not import it, and copying the literal
// into the form is exactly what that module's docblock forbids.
import { EDITOR_MAX_ACTIVE_CLAIMS } from "@/lib/editor/capacity";
import { routeHandler } from "@/lib/api/json-boundary";

/** What the page renders. `none` = has not applied. */
export type EditorApplicationState = "none" | "pending" | "approved" | "revoked";

async function getHandler() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const [profile, user] = await Promise.all([
    prisma.editorProfile.findUnique({
      where: { userId: userId! },
      select: {
        approvedAt: true,
        active: true,
        createdAt: true,
        applicationAnswers: true,
      },
    }),
    prisma.user.findUnique({
      where: { id: userId! },
      select: { email: true },
    }),
  ]);

  const state: EditorApplicationState = !profile
    ? "none"
    : !profile.active
      ? "revoked"
      : profile.approvedAt
        ? "approved"
        : "pending";

  return NextResponse.json({
    state,
    appliedAt: profile?.createdAt ?? null,
    /** Shown on the form as "we reply here". NOT an input. */
    accountEmail: user?.email ?? null,
    /**
     * So the capacity question can state the concurrency rule with the real
     * number instead of implying a throughput Ripple cannot honour.
     */
    maxActiveClaims: EDITOR_MAX_ACTIVE_CLAIMS,
    /**
     * The answers already on file, so a pending applicant editing a broken
     * portfolio link starts from what they wrote rather than from an empty
     * form. Null for an editor an admin added directly.
     */
    answers: (profile?.applicationAnswers ?? null) as EditorApplicationAnswers | null,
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

  const result = await registerSelfServeEditor({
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
            : "Editor access on this account is switched off, so this application cannot be changed. Reply to any Ripple email and we will take a look.",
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
