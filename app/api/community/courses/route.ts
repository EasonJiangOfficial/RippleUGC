/**
 * Community course list + create (leader only).
 *  - GET  /api/community/courses        → full course tree (incl. unpublished)
 *  - POST /api/community/courses        → create a course
 *
 * Guarded by requireOrgLeader() — a COMMUNITY or BRAND org leader, scoped to
 * their own org (Course rows are keyed by the org id).
 *
 * ═══ THE ONE EXCEPTION: `GET ?scope=all` ════════════════════════════════════
 *
 * Owner, 2026-09-05: *"There are already courses, like the course 'Feature Build
 * Out for Organizations'. Repurpose that for Ripple onboarding in general."*
 *
 * Adopting a course into the platform org (POST /api/admin/creator-roadmap/
 * adopt-course) means first SEEING it, and every course listing in this repo is
 * `brandId`-scoped by design — which is exactly the tenant boundary that must
 * not be loosened. So the cross-org read is a separate, explicit branch that
 * runs BEFORE `requireOrgLeader` and is gated on `requireAdmin(
 * "page:creator-roadmap")` instead: a platform admin, never an org leader, and
 * never reachable by omitting a header. It adds `orgName` / `isPlatformOrg` per
 * course so the admin tab can say which library a lesson actually lives in —
 * `resolveCreatorStepMedia` refuses a lesson outside the platform org, so a
 * foreign lesson has to be VISIBLY unusable until its course is adopted.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireOrgLeader } from "@/lib/community/auth";
import { requireAdmin } from "@/lib/admin-auth";
import { refusePlatformStaffWrite } from "@/lib/org/staff-write-guard";
import { getCoursesForLeader } from "@/lib/community/courses";
import { parseCourseKind, navFeatureKeyForCourseKind } from "@/lib/community/course-kind";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { routeHandler } from "@/lib/api/json-boundary";

/**
 * A FOREIGN course's lesson, reduced to what the adopt screen actually renders.
 *
 * `getCoursesForLeader` returns the LEADER projection — raw `videoPath` and
 * `pdfPath` (S3 object keys), the whole `textContent` body, the lesson's
 * outbound links and its attached library items. That is correct for a leader
 * reading their OWN org. It is not correct for `?scope=all`, which is gated on
 * `page:creator-roadmap` — a grant declared NOT sensitive (`GRANT_IS_SENSITIVE`,
 * lib/admin/surfaces.ts), so a scoped partner admin holding only the roadmap
 * page would otherwise read every customer org's course bodies and storage keys
 * off one screen the grant picker never warns about.
 *
 * The admin picking a course to adopt needs one thing: which course, in whose
 * library, holding how many lessons, and does each lesson have anything in it.
 * So the flags survive and the content does not. Once the course IS adopted it
 * is the platform org's own, and the full projection returns with it.
 */
function redactForeignLesson(lesson: Record<string, unknown>) {
  return {
    id: lesson.id,
    title: lesson.title,
    sortOrder: lesson.sortOrder,
    durationSec: lesson.durationSec,
    hasVideo: lesson.hasVideo,
    hasPdf: lesson.hasPdf,
    hasText: lesson.hasText,
    isEmpty: lesson.isEmpty,
    // Deliberately absent: videoPath, pdfPath, textContent, description,
    // resources, orgResources.
  };
}

/**
 * Every course in every org, for a platform admin picking one to adopt.
 *
 * ponytail: one `getCoursesForLeader` call per org that actually owns a course,
 * rather than a second copy of that function's include/projection tree. N is
 * "orgs with at least one course", not "orgs" — a handful today. If that ever
 * grows into the hundreds, widen `getCoursesForLeader` to take a brandId list
 * instead of duplicating the projection here.
 */
async function coursesForPlatformAdmin(kind: ReturnType<typeof parseCourseKind>) {
  const orgIds = (
    await prisma.course.findMany({
      where: { kind },
      select: { brandId: true },
      distinct: ["brandId"],
    })
  ).map((c) => c.brandId);

  // `Course.brandId` is a bare org id with no FK, so the org row is a second
  // read. A course whose org has since been deleted still lists — with an
  // honest "Unknown org" — rather than vanishing from the adopt screen.
  const orgs = await prisma.user.findMany({
    where: { id: { in: orgIds } },
    select: { id: true, name: true, email: true, isPlatformOrg: true },
  });
  const byId = new Map(orgs.map((o) => [o.id, o]));

  const out = [];
  for (const orgId of orgIds) {
    const org = byId.get(orgId);
    const isPlatformOrg = org?.isPlatformOrg === true;
    for (const course of await getCoursesForLeader(orgId, kind)) {
      out.push({
        ...course,
        modules: isPlatformOrg
          ? course.modules
          : course.modules.map((m) => ({
              id: m.id,
              title: m.title,
              sortOrder: m.sortOrder,
              lessons: m.lessons.map(redactForeignLesson),
            })),
        orgName: org?.name ?? org?.email ?? "Unknown org",
        isPlatformOrg,
      });
    }
  }
  return out;
}

export async function GET(req: NextRequest) {
  const kindParam = new URL(req.url).searchParams.get("kind");
  // BEFORE requireOrgLeader on purpose: a platform admin need not hold an org
  // leader seat, and this branch has its own, stricter guard.
  if (new URL(req.url).searchParams.get("scope") === "all") {
    const { error: adminError } = await requireAdmin("page:creator-roadmap");
    if (adminError) return adminError;
    return NextResponse.json({
      courses: await coursesForPlatformAdmin(parseCourseKind(kindParam)),
    });
  }

  const { orgId, userId, error } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  const kind = parseCourseKind(kindParam);
  // The nav key FOLLOWS THE KIND. Recorded calls is a Course twin with its own
  // nav row and its own toggle, so gating both on "course" would make hiding
  // Course silently hide Recorded calls too.
  const disabled = await refuseHiddenNavFeature(orgId!, userId!, navFeatureKeyForCourseKind(kind));
  if (disabled) return disabled;
  const courses = await getCoursesForLeader(orgId!, kind);
  return NextResponse.json({ courses });
}

const createSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000).optional(),
  kind: z.enum(["COURSE", "RECORDED_CALLS"]).optional(),
});

async function postHandler(req: NextRequest) {
  const { orgId, userId, error, teamRole } = await requireOrgLeader({ allowStaff: true });
  if (error) return error;
  // The RIPPLE PLATFORM pool seat writes NOTHING. A real employing org's
  // staff may still add content (owner, 2026-08-19). See
  // lib/org/staff-write-guard.ts.
  const platformStaffDenied = refusePlatformStaffWrite(teamRole);
  if (platformStaffDenied) return platformStaffDenied;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Same rule as GET: the nav key follows the kind being created, so a hidden
  // Course cannot block creating a recorded call, and vice versa.
  const disabled = await refuseHiddenNavFeature(
    orgId!,
    userId!,
    navFeatureKeyForCourseKind(parseCourseKind(parsed.data.kind)),
  );
  if (disabled) return disabled;

  const course = await prisma.course.create({
    data: {
      brandId: orgId!,
      title: parsed.data.title,
      summary: parsed.data.summary ?? null,
      kind: parseCourseKind(parsed.data.kind),
    },
  });
  return NextResponse.json({ course }, { status: 201 });
}

export const POST = routeHandler("community/courses POST", postHandler);
