/**
 * ADMIN EDITOR APPLICATION REVIEW.
 *
 *   GET  /api/admin/editors — the review queue. Pending applications FIRST.
 *   POST /api/admin/editors — approve or decline ONE application.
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
  reviewEditorApplication,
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
    decision: z.enum(["APPROVE", "DECLINE"]),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((v) => Boolean(v.userId || v.email), {
    message: "userId or email is required",
  });

async function getHandler() {
  const { error } = await requireAdmin("page:editors");
  if (error) return error;

  const profiles = await prisma.editorProfile.findMany({
    select: {
      id: true,
      userId: true,
      status: true,
      portfolioUrl: true,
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

export const GET = routeHandler("admin/editors GET", getHandler);
export const POST = routeHandler("admin/editors POST", postHandler);
