/**
 * Community Courses data layer.
 *
 * Course → Module → Lesson, scoped to a COMMUNITY org by `brandId`. Every
 * mutation a leader makes is ownership-checked by chaining the where clause up
 * to the owning community (a leader of community A can never touch community B's
 * content), so the route handlers stay thin. Member-facing reads only ever see
 * PUBLISHED courses. See docs/plans/community-courses-roadmap.md.
 */
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";

/** Lesson resource links ([{label, url}]) — shared by the lesson create/update routes. */
export const resourceSchema = z
  .array(z.object({ label: z.string().min(1).max(120), url: z.string().url().max(2048) }))
  .max(20);

/** Lesson fields safe to return to a leader (NEVER the raw videoPath to members). */
const LESSON_SELECT = {
  id: true,
  title: true,
  description: true,
  videoPath: true,
  durationSec: true,
  resources: true,
  sortOrder: true,
} as const;

/** Full course tree for the leader builder (includes unpublished). */
export function getCoursesForLeader(brandId: string) {
  return prisma.course.findMany({
    where: { brandId },
    orderBy: { createdAt: "asc" },
    include: {
      modules: {
        orderBy: { sortOrder: "asc" },
        include: { lessons: { orderBy: { sortOrder: "asc" }, select: LESSON_SELECT } },
      },
    },
  });
}

/**
 * Published course tree for a MEMBER. Strips the raw `videoPath` and instead
 * exposes:
 *   - `hasVideo`      — whether the lesson has an uploaded video
 *   - `previewUrl`    — a short-lived signed URL for VIDEO lessons only, used to
 *                       render a muted first-frame row thumbnail (there is no
 *                       thumbnail column in the schema). Best-effort: `null` if
 *                       signing fails.
 *   - `watched`       — whether `viewerId` has completed the lesson (checkmarks)
 *
 * The main player still fetches a fresh signed URL from the /play route (which
 * re-checks membership), so playback behaviour is unchanged.
 */
export async function getPublishedCoursesForMember(brandId: string, viewerId?: string) {
  const courses = await prisma.course.findMany({
    where: { brandId, published: true },
    orderBy: { createdAt: "asc" },
    include: {
      modules: {
        orderBy: { sortOrder: "asc" },
        include: {
          lessons: {
            orderBy: { sortOrder: "asc" },
            select: {
              id: true,
              title: true,
              description: true,
              durationSec: true,
              resources: true,
              sortOrder: true,
              videoPath: true,
            },
          },
        },
      },
    },
  });

  const allLessons = courses.flatMap((c) => c.modules.flatMap((m) => m.lessons));

  // Watched flags for this viewer → progress checkmarks in the lesson list.
  const watchedIds = new Set<string>();
  if (viewerId && allLessons.length > 0) {
    const progress = await prisma.lessonProgress.findMany({
      where: {
        userId: viewerId,
        lessonId: { in: allLessons.map((l) => l.id) },
        watchedAt: { not: null },
      },
      select: { lessonId: true },
    });
    for (const p of progress) watchedIds.add(p.lessonId);
  }

  // Sign one short-lived preview URL per VIDEO lesson (row first-frame thumb).
  // Best-effort + parallel; a failure just falls back to a play-icon tile.
  const previewEntries = await Promise.all(
    allLessons
      .filter((l) => l.videoPath)
      .map(async (l) => {
        const url = await createSignedDownloadUrl(l.videoPath as string).catch(() => null);
        return [l.id, url] as const;
      }),
  );
  const previewById = new Map(previewEntries);

  return courses.map((c) => ({
    ...c,
    modules: c.modules.map((m) => ({
      ...m,
      lessons: m.lessons.map(({ videoPath, ...l }) => ({
        ...l,
        hasVideo: !!videoPath,
        previewUrl: videoPath ? previewById.get(l.id) ?? null : null,
        watched: watchedIds.has(l.id),
      })),
    })),
  }));
}

/** Course owned by this community, or null. */
export function findOwnedCourse(brandId: string, courseId: string) {
  return prisma.course.findFirst({ where: { id: courseId, brandId }, select: { id: true } });
}

/** Module whose course belongs to this community, or null. */
export function findOwnedModule(brandId: string, moduleId: string) {
  return prisma.courseModule.findFirst({
    where: { id: moduleId, course: { brandId } },
    select: { id: true, courseId: true },
  });
}

/** Lesson whose module's course belongs to this community, or null. */
export function findOwnedLesson(brandId: string, lessonId: string) {
  return prisma.lesson.findFirst({
    where: { id: lessonId, module: { course: { brandId } } },
    select: { id: true, videoPath: true },
  });
}

/** Lesson + its owning community + course-published state — for member playback
 *  and watch-progress (durationSec drives the >=90% auto-complete threshold). */
export function getLessonForPlayback(lessonId: string) {
  return prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      videoPath: true,
      durationSec: true,
      module: { select: { course: { select: { brandId: true, published: true } } } },
    },
  });
}

/** Next sortOrder for a new module within a course (append to the end). */
export async function nextModuleSortOrder(courseId: string): Promise<number> {
  const last = await prisma.courseModule.findFirst({
    where: { courseId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}

/** Next sortOrder for a new lesson within a module (append to the end). */
export async function nextLessonSortOrder(moduleId: string): Promise<number> {
  const last = await prisma.lesson.findFirst({
    where: { moduleId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
}
