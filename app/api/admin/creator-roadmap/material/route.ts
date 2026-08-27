/**
 * POST /api/admin/creator-roadmap/material — mint an EMPTY lesson to hang a
 * creator-roadmap step's uploaded material on.
 *
 * ═══ WHY THIS ROUTE EXISTS AT ALL ════════════════════════════════════════════
 *
 * Owner, 2026-08-16: *"for attaching media to roadmap items I should be able to
 * just upload vids, pdfs, links, etc. it shouldn't just be attaching stuff in
 * ripple resources"*.
 *
 * The storage side was already right — a step carries a `lessonId`, and a
 * `Lesson` already holds a video, a PDF, notes AND an array of links at once
 * (see `CreatorRoadmapStepOverride.lessonId`). What was missing was a way to
 * GET a lesson without leaving the tab: `POST /api/community/courses/lessons`
 * needs a `moduleId`, and an admin attaching a video to "Connect your accounts"
 * has no reason to know that Ripple's library is courses → modules → lessons.
 *
 * So this is the ONE new server surface, and it does exactly one thing the
 * existing routes cannot: resolve (or lazily create) a container in the
 * platform org and return a fresh lesson id. Everything afterwards — the
 * presigned upload, the multipart upload, attaching the path, the links, the
 * notes, the delete — reuses `/api/community/courses/lessons/[id]/*` unchanged,
 * because `requireOrgLeader()` already resolves the platform org for an admin
 * carrying `x-admin-platform-scope` (lib/community/admin-platform-scope.ts).
 *
 * ═══ THE CONTAINER ══════════════════════════════════════════════════════════
 *
 * One course, one module, both in the platform org, both found by title and
 * created only if absent. The course is left UNPUBLISHED on purpose: nothing
 * about creator-roadmap material belongs in the editor course a member works
 * through, and `resolveCreatorStepMedia` never looks at `published` — it scopes
 * by platform org and lesson id only. So an unpublished container is invisible
 * to members and fully functional for the roadmap.
 *
 * ═══ GUARD ═════════════════════════════════════════════════════════════════
 *
 * `requireAdmin("page:creator-roadmap")` — the same guard the tab's other write already goes through
 * (`PATCH /api/admin/settings`). Deliberately NOT `requireOrgLeader()`: this
 * writes platform-wide content, and every real org leader passes that one.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { getOrCreatePlatformOrg } from "@/lib/platform-org";
import { nextLessonSortOrder } from "@/lib/community/courses";
import { routeHandler } from "@/lib/api/json-boundary";
// The container's names live in lib/, not here: an App Router `route.ts` may
// only export the HTTP verbs Next recognises (app/__tests__/page-module-export-surface.test.ts).
import {
  ROADMAP_MATERIAL_COURSE_TITLE,
  ROADMAP_MATERIAL_MODULE_TITLE,
} from "@/lib/creator/onboarding-roadmap-overrides";

const schema = z.object({ title: z.string().min(1).max(200) });

async function postHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:creator-roadmap");
  if (error) return error;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const org = await getOrCreatePlatformOrg(prisma);

  // ponytail: find-then-create rather than an upsert, because there is no
  // unique index on (brandId, title) and adding one is a schema change. Two
  // admins clicking "add a video" in the same second could mint two containers;
  // the cost of that is a duplicate empty course in one library, not a broken
  // step. Promote to a real unique constraint if this ever gets concurrent.
  const course =
    (await prisma.course.findFirst({
      where: { brandId: org.id, title: ROADMAP_MATERIAL_COURSE_TITLE },
      select: { id: true },
    })) ??
    (await prisma.course.create({
      data: { brandId: org.id, title: ROADMAP_MATERIAL_COURSE_TITLE, published: false },
      select: { id: true },
    }));

  const courseModule =
    (await prisma.courseModule.findFirst({
      where: { courseId: course.id, title: ROADMAP_MATERIAL_MODULE_TITLE },
      select: { id: true },
    })) ??
    (await prisma.courseModule.create({
      data: { courseId: course.id, title: ROADMAP_MATERIAL_MODULE_TITLE },
      select: { id: true },
    }));

  const lesson = await prisma.lesson.create({
    data: {
      moduleId: courseModule.id,
      title: parsed.data.title,
      sortOrder: await nextLessonSortOrder(courseModule.id),
    },
    select: { id: true },
  });

  return NextResponse.json({ lessonId: lesson.id }, { status: 201 });
}

export const POST = routeHandler("admin/creator-roadmap/material POST", postHandler);
