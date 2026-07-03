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

/** Lesson resource links ([{label, url}]) — shared by the lesson create/update routes. */
export const resourceSchema = z
  .array(z.object({ label: z.string().min(1).max(120), url: z.string().url().max(2048) }))
  .max(20);

/** Lesson fields safe to return to a leader (NEVER the raw videoPath to members). */
const LESSON_SELECT = {
  id: true,
  title: true,
  description: true,
  contentType: true,
  videoPath: true,
  pdfPath: true,
  textContent: true,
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
 * Published course tree for a MEMBER. Strips `videoPath` (members get a signed
 * URL via the play route instead) and exposes only a `hasVideo` flag.
 */
export async function getPublishedCoursesForMember(brandId: string) {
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
              contentType: true,
              durationSec: true,
              resources: true,
              sortOrder: true,
              videoPath: true,
              pdfPath: true,
              textContent: true,
            },
          },
        },
      },
    },
  });
  // Strip raw storage paths (members fetch a signed URL via the play route);
  // expose only hasVideo/hasPdf flags. Text is safe to inline.
  return courses.map((c) => ({
    ...c,
    modules: c.modules.map((m) => ({
      ...m,
      lessons: m.lessons.map(({ videoPath, pdfPath, ...l }) => ({
        ...l,
        hasVideo: !!videoPath,
        hasPdf: !!pdfPath,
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
    select: { id: true, videoPath: true, pdfPath: true },
  });
}

/** Lesson + its owning community + course-published state — for member playback
 *  and watch-progress (durationSec drives the >=90% auto-complete threshold). */
export function getLessonForPlayback(lessonId: string) {
  return prisma.lesson.findUnique({
    where: { id: lessonId },
    select: {
      contentType: true,
      videoPath: true,
      pdfPath: true,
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
