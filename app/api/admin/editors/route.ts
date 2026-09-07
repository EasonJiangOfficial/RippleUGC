/**
 * ADMIN EDITOR APPLICATION REVIEW + MARKETPLACE EDITOR PROVISIONING.
 *
 *   GET    /api/admin/editors — the review queue. Pending applications FIRST.
 *   POST   /api/admin/editors — decide ONE row: APPROVE / DECLINE an
 *                               application, GRANT a seat to an existing
 *                               account, or CREATE the account and grant it in
 *                               one step (full admin only).
 *   PATCH  /api/admin/editors — flip an existing editor's scope.
 *   DELETE /api/admin/editors — revoke (soft: active = false).
 *
 * ⚠️ PATCH, DELETE AND THE `GRANT` BRANCH WERE DELETED BY A MERGE, AND
 * `AdminEditorsTab` HAS BEEN CALLING THEM THE WHOLE TIME. The 2026-08-26 merge
 * took main's review-only version of this file wholesale, so the mounted admin
 * tab's scope toggle and revoke button 405'd, its "Add editor" and "Reactivate"
 * 400'd, and its GET lost every column `editorRowState` reads — which rendered
 * EVERY applicant as "revoked" and left no Approve button to press. Nothing
 * caught it because both sides are tested against mocks of each other. The two
 * halves are merged here rather than one being deleted: an APPLICATION REVIEW
 * (`status`, and the approval email) and an ADMIN GRANT (`approvedAt`/`active`,
 * which is what the editor gates actually read) are different acts on the same
 * row, and this route is the only door to either.
 *
 * ⚠️ APPROVE AND DECLINE ARE ONE ENDPOINT WITH A `decision` FIELD, not two
 * verbs. They are the same write to the same row and differ only in the value
 * stamped; two endpoints would be two places for "reviewed" to drift.
 *
 * ═══ TWO INDEPENDENT ADMIN CHECKS, ON PURPOSE ══════════════════════════════
 * `requireAdmin("page:editors")` here (session `adminRole`), AND a second re-verification
 * against `User.adminRole` IN THE DATABASE inside `lib/editor/provisioning.ts`.
 * The second is not redundant: it is what makes the rule hold for a FUTURE
 * caller — a script, a worker job, another route — that forgets this guard.
 *
 * The self-serve counterpart (`/api/become-editor`) writes a PENDING row and
 * nothing else. It cannot approve and cannot mint a seat; this route is the
 * only door to either.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { normaliseEmail } from "@/lib/email/outbox";
import { routeHandler } from "@/lib/api/json-boundary";
import {
  EDITOR_PROFILE_STATUS,
  createEditorAccount,
  provisionMarketplaceEditor,
  revokeMarketplaceEditor,
  reviewEditorApplication,
  setMarketplaceEditorScope,
} from "@/lib/editor/provisioning";

const MAX_ROWS = 500;

const reviewSchema = z
  .object({
    userId: z.string().min(1).max(255).optional(),
    // .trim() BEFORE .email(): a copy-pasted address routinely carries
    // leading/trailing whitespace, and zod's .email() format check rejects it
    // outright — validating the raw string would 400 an admin for exactly the
    // "Editor@Example.com " case `normaliseEmail` exists to handle.
    email: z.string().trim().email().optional(),
    // ⚠️ `GRANT` IS A THIRD DECISION, NOT AN ABSENT ONE. An admin adding an
    // editor who never applied, or reactivating a revoked one, is a real act
    // with no application to review — but a body with NO decision at all stays
    // a 400, because "the client forgot the field" must never silently mean
    // "mint this person a seat".
    // ⚠️ `CREATE` is a FOURTH decision: an editor Ripple hired directly, who
    // has no Ripple account yet. It is the only branch that mints a
    // credential-bearing account, which is why it is gated harder below.
    decision: z.enum(["APPROVE", "DECLINE", "GRANT", "CREATE"]),
    /** GRANT/CREATE only. Omit for the general Ripple pool (the owner's default). */
    globalScope: z.boolean().optional(),
    note: z.string().trim().max(1000).optional(),
    /**
     * CREATE only. Same floor as app/api/auth/register/route.ts — a password
     * this endpoint accepts must be one the login form would have accepted.
     * ⛔ Never logged, never echoed back: it flows straight into bcrypt.
     */
    password: z.string().min(8, "Password must be at least 8 characters").max(200).optional(),
    /** CREATE only. Falls back to the local part of the email. */
    name: z.string().trim().max(200).optional(),
  })
  .refine((v) => Boolean(v.userId || v.email), {
    message: "userId or email is required",
  })
  .refine((v) => v.decision !== "CREATE" || Boolean(v.email && v.password), {
    message: "An email and a password are required to create an editor account.",
  });

async function getHandler() {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const profiles = await prisma.editorProfile.findMany({
    // ⚠️ BOTH COLUMN SETS. `status` drives this route's own PENDING-first sort
    // and the applicant's own /become-editor screen; `active` + `approvedAt` +
    // `globalScope` are what `editorRowState` in AdminEditorsTab reads and what
    // the editor gates (lib/editor/scope.ts, course-access, the roadmap page)
    // actually enforce. Serving only the first set is what made every applicant
    // render as "revoked".
    select: {
      id: true,
      userId: true,
      status: true,
      globalScope: true,
      active: true,
      approvedAt: true,
      grantedByUserId: true,
      grantedAt: true,
      // The self-serve form writes `answers` (applyToBecomeEditor); the older
      // admin path wrote `applicationAnswers`. The tab reads whichever is set.
      applicationAnswers: true,
      portfolioUrl: true,
      weeklyVideoCapacity: true,
      answers: true,
      appliedAt: true,
      reviewedAt: true,
      reviewedByUserId: true,
      reviewNote: true,
      onboardingCompletedAt: true,
      user: { select: { name: true, email: true } },
    },
    // ⚠️ PENDING FIRST. A pending row is the only row in this table that needs
    // a decision, so it must never be buried under the already-approved ones.
    // Postgres cannot order by an arbitrary string enum, so the sort is done in
    // JS below over a bounded page.
    // ponytail: one 500-row page sorted in JS. If the table ever outgrows that,
    // split into two queries (PENDING, then the rest) with real pagination.
    orderBy: [{ appliedAt: "asc" }],
    take: MAX_ROWS,
  });

  const rank = (status: string) =>
    status === EDITOR_PROFILE_STATUS.PENDING ? 0 : 1;

  return NextResponse.json({
    editors: [...profiles].sort(
      (a, b) => rank(a.status) - rank(b.status),
    ),
    statuses: Object.values(EDITOR_PROFILE_STATUS),
  });
}

async function postHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin("page:editors");
  if (error) return error;

  const parsed = reviewSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      {
        error:
          parsed.error.issues[0]?.message ??
          "userId or email, and a decision, are required",
      },
      { status: 400 },
    );
  }

  /**
   * ⚠️ CREATE IS GATED ON FULL ADMIN, NOT ON `page:editors`. Every other branch
   * here changes an existing account's editor status; this one MINTS a
   * credential-bearing account with a password the caller chooses. That is the
   * strictest thing this route can do, so it takes the strictest gate the
   * codebase has — bare `requireAdmin()`, which is full-admin-only and does not
   * consult the scoped-grant table at all (see lib/admin-auth.ts). A scoped
   * `page:editors` partner passing the guard above is still refused here.
   *
   * It also runs BEFORE the email→user lookup below, because for CREATE the
   * absence of that user is the point, not a 404.
   */
  if (parsed.data.decision === "CREATE") {
    const { userId: fullAdminId, error: notFullAdmin } = await requireAdmin();
    if (notFullAdmin) return notFullAdmin;

    const created = await createEditorAccount({
      actorUserId: fullAdminId!,
      email: parsed.data.email!,
      password: parsed.data.password!,
      name: parsed.data.name ?? null,
      globalScope: parsed.data.globalScope,
    });
    if (!created.ok) {
      return NextResponse.json({ error: created.message }, { status: created.status });
    }
    // ⛔ The password is deliberately absent from this body.
    return NextResponse.json({
      ok: true,
      userId: created.userId,
      editorProfileId: created.editorProfileId,
      globalScope: created.globalScope,
      platformSeatId: created.platformSeatId,
    });
  }

  let targetUserId = parsed.data.userId;
  if (!targetUserId) {
    const target = await prisma.user.findUnique({
      where: { email: normaliseEmail(parsed.data.email!) },
      select: { id: true },
    });
    if (!target) {
      return NextResponse.json({ error: "No user with that email." }, { status: 404 });
    }
    targetUserId = target.id;
  }

  if (parsed.data.decision === "GRANT") {
    const granted = await provisionMarketplaceEditor({
      actorUserId: actorUserId!,
      targetUserId,
      source: "ADMIN_DIRECT",
      globalScope: parsed.data.globalScope,
    });
    if (!granted.ok) {
      return NextResponse.json({ error: granted.message }, { status: granted.status });
    }
    return NextResponse.json({
      ok: true,
      editorProfileId: granted.editorProfileId,
      globalScope: granted.globalScope,
      created: granted.created,
      platformSeatId: granted.platformSeatId,
    });
  }

  const result = await reviewEditorApplication({
    actorUserId: actorUserId!,
    targetUserId,
    decision: parsed.data.decision,
    note: parsed.data.note ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }

  return NextResponse.json({
    ok: true,
    editorProfileId: result.editorProfileId,
    status: result.status,
    platformSeatId: result.platformSeatId,
  });
}

const scopeSchema = z.object({
  userId: z.string().min(1).max(255),
  globalScope: z.boolean(),
});

async function patchHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin("page:editors");
  if (error) return error;

  const parsed = scopeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "userId and globalScope are required" },
      { status: 400 },
    );
  }

  const result = await setMarketplaceEditorScope({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
    globalScope: parsed.data.globalScope,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, globalScope: result.globalScope });
}

const revokeSchema = z.object({ userId: z.string().min(1).max(255) });

async function deleteHandler(req: Request) {
  const { userId: actorUserId, error } = await requireAdmin("page:editors");
  if (error) return error;

  const parsed = revokeSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const result = await revokeMarketplaceEditor({
    actorUserId: actorUserId!,
    targetUserId: parsed.data.userId,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}

export const GET = routeHandler("admin/editors GET", getHandler);
export const POST = routeHandler("admin/editors POST", postHandler);
export const PATCH = routeHandler("admin/editors PATCH", patchHandler);
export const DELETE = routeHandler("admin/editors DELETE", deleteHandler);
