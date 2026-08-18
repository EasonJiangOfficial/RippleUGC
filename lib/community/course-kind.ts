/**
 * Course vs Recorded calls share Course/Module/Lesson rows.
 * This module is client-safe (no imports) so nav and builders can share it.
 */

export const COURSE_KINDS = ["COURSE", "RECORDED_CALLS"] as const;
export type CourseKind = (typeof COURSE_KINDS)[number];

export function parseCourseKind(raw: unknown): CourseKind {
  return raw === "RECORDED_CALLS" ? "RECORDED_CALLS" : "COURSE";
}

/** Member-block key that 404s this collection's member routes. */
export function memberBlockForCourseKind(
  kind: CourseKind | string | null | undefined,
): "course" | "recorded-calls" {
  return kind === "RECORDED_CALLS" ? "recorded-calls" : "course";
}

/**
 * Recorded calls never require watching a video (or finishing the previous
 * item) before the member can open the next one or press Finish.
 */
export function skipLessonVideoFinishGate(
  kind: CourseKind | string | null | undefined,
): boolean {
  return kind === "RECORDED_CALLS";
}

/**
 * The org NAV FEATURE key for a course kind.
 *
 * Recorded calls is a Course twin with its OWN nav row and its OWN visibility
 * toggle, so the two gate independently. Reusing "course" for both would make
 * hiding Course silently hide Recorded calls, which is the class of surprise
 * the toggles exist to avoid.
 */
export function navFeatureKeyForCourseKind(
  kind: CourseKind,
): "course" | "recorded-calls" {
  return kind === "RECORDED_CALLS" ? "recorded-calls" : "course";
}
