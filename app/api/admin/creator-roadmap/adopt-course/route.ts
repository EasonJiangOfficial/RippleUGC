/**
 * POST /api/admin/creator-roadmap/adopt-course — take an EXISTING course over
 * as Ripple's own onboarding course.
 *
 * ═══ WHY A ROUTE AND NOT A SCRIPT ═══════════════════════════════════════════
 *
 * Owner, 2026-09-04, verbatim: *"There are already courses, like the course
 * 'Feature Build Out for Organizations'. Repurpose that for Ripple onboarding
 * in general."*
 *
 * That is a one-line database edit (`Course.brandId`) and it would have been
 * tempting to ship it as a one-off script. It is a route because the owner will
 * do it on PRODUCTION, on a course he picks by eye, at a moment nobody is
 * running a terminal for him. A click beats a script somebody has to be asked
 * to run.
 *
 * ⚠️ THERE IS NO UNDO. Adopting a SECOND course moves a second course; it does
 * not give the first one back. Nothing in this app can return an adopted course
 * to the org that built it, so the admin card says so above the button.
 *
 * ═══ WHAT ADOPTING ACTUALLY DOES ════════════════════════════════════════════
 *
 * `Course.brandId` is a BARE org id with no FK (see lib/editor/course-access.ts),
 * and every course read in this repo is `brandId`-scoped. So moving the id IS
 * the whole migration: the course, its modules and its lessons leave the org
 * that built them and land in the platform org, where
 * `resolveCreatorStepMedia` will sign their videos for a creator's roadmap.
 * Nothing is copied, no lesson id changes, and every step already pointing at
 * one of those lessons keeps working.
 *
 *   · `published` is forced FALSE. Roadmap material is not a course a member
 *     works through, and `resolveCreatorStepMedia` never reads `published`.
 *   · The title becomes "Ripple onboarding" unless the caller passes one.
 *   · ⚠️ IT MOVES, IT DOES NOT COPY. The org that authored the course loses it
 *     from their library. That is the owner's intent for a Ripple-authored
 *     course sitting in the wrong org; it is not something to do to a customer's
 *     own material.
 *
 * ═══ THE ONE THING THAT MUST *NOT* TRAVEL: LIBRARY ATTACHMENTS ══════════════
 *
 * Modules and lessons hang off `Course` by FK, so they move with it. Attached
 * ORG RESOURCES do not: `LessonOrgResource` joins a lesson to an `OrgResource`
 * row that carries its OWN `brandId` and its own S3 key, and it stays pointing
 * at the origin org's private file after the course has left.
 *
 * That is a live leak, not a tidiness point. `resolveCreatorStepMedia`
 * (lib/creator/onboarding-roadmap.ts) hands the lesson's `orgResources` to
 * `projectAttachedOrgResources(..., { sign: true })`, which signs `storagePath`
 * with no brand check at all. Attach such a lesson to a roadmap step and EVERY
 * creator's roadmap payload carries a signed URL for a customer org's private
 * PDF — a file that org still owns, can still edit, and can silently swap under
 * us.
 *
 * So the adopt write DETACHES every join whose resource belongs to another org,
 * in the SAME transaction as the move. Ripple's own resources (already in the
 * platform org) are left alone, which is what makes re-adopting an adopted
 * course still a no-op. The lesson keeps its video, its PDF column and its
 * links — only the other org's library items go.
 *
 * ═══ IDEMPOTENT, AND DELIBERATELY NOT A RE-RENAME ═══════════════════════════
 *
 * A course ALREADY in the platform org is left titled as it is (unless the
 * caller passes an explicit title) and answers `alreadyAdopted: true`. A blind
 * re-rename would make a double-click, or a second admin clicking the same
 * button, silently undo a title someone edited in the course builder
 * afterwards — the brief says the title stays editable, and this is what makes
 * that true.
 *
 * ═══ GUARD AND RECORD ═══════════════════════════════════════════════════════
 *
 * `requireAdmin("page:creator-roadmap")` — the same grant the tab's other two
 * writes go through. This repo has no admin audit MODEL (there is no
 * `AdminAuditLog`, and inventing one for a single route is a schema change
 * nothing else would write to), so the record is a structured server log line,
 * the same shape `app/api/admin/escrow/[brandId]/adjust` uses. It names the
 * acting admin, the course, and both org ids, which is what a "who moved this
 * course" question actually needs.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { routeHandler } from "@/lib/api/json-boundary";

/**
 * The name an adopted course takes unless the admin types one.
 *
 * NOT exported: an App Router `route.ts` may only export the HTTP verbs Next
 * recognises (app/__tests__/page-module-export-surface.test.ts). The admin tab
 * spells the same words in its own button label rather than importing them.
 */
const ADOPTED_ONBOARDING_COURSE_TITLE = "Ripple onboarding";

const schema = z.object({
  courseId: z.string().min(1).max(128),
  title: z.string().trim().min(1).max(200).optional(),
});

async function postHandler(req: NextRequest) {
  const { userId, error } = await requireAdmin("page:creator-roadmap");
  if (error) return error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const course = await prisma.course.findUnique({
    where: { id: parsed.data.courseId },
    select: { id: true, brandId: true, title: true },
  });
  if (!course) {
    return NextResponse.json({ error: "Course not found" }, { status: 404 });
  }

  const org = await getOrCreatePlatformOrg(prisma);
  const alreadyAdopted = course.brandId === org.id;

  // Already ours: only an EXPLICIT title changes anything. See the idempotency
  // note in the header — a re-rename here is how a double-click loses an edit.
  const title =
    parsed.data.title ??
    (alreadyAdopted ? course.title : ADOPTED_ONBOARDING_COURSE_TITLE);

  // ONE transaction: the course never sits in the platform org with another
  // org's library items still attached, not even for the width of a request.
  // See the header — those joins are what `resolveCreatorStepMedia` signs.
  const [detached, updated] = await prisma.$transaction([
    prisma.lessonOrgResource.deleteMany({
      where: {
        lesson: { module: { courseId: course.id } },
        resource: { brandId: { not: org.id } },
      },
    }),
    prisma.course.update({
      where: { id: course.id },
      data: { brandId: org.id, title, published: false },
      select: { id: true, brandId: true, title: true, published: true },
    }),
  ]);

  console.warn(
    `[admin/creator-roadmap/adopt-course] admin=${userId ?? "unknown"} course=${course.id} ` +
      `fromOrg=${course.brandId} toOrg=${org.id} title=${JSON.stringify(updated.title)} ` +
      `alreadyAdopted=${alreadyAdopted} detachedForeignResources=${detached.count}`,
  );

  return NextResponse.json({
    course: updated,
    alreadyAdopted,
    detachedForeignResources: detached.count,
  });
}

export const POST = routeHandler("admin/creator-roadmap/adopt-course POST", postHandler);
