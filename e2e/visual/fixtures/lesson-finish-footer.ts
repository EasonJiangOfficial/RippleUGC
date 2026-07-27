/**
 * Visual-verification fixtures — the lesson Finish footer
 * (components/community/MemberCourseView.tsx `LessonFinishFooter`).
 *
 * Plain prop objects, never a query. The harness renders the REAL exported
 * component against these, so what is captured is the shipping markup rather
 * than a copy that can drift — see e2e/visual/README.md.
 *
 * The states worth SEEING are the ones a member is actually stuck in: the
 * ordinary locked gate, the unlocked Finish, and every way a failed progress
 * ping can present — including the one with a way out (a retry button) and the
 * one that deliberately has none.
 */
export type LessonFinishFooterFixture = {
  label: string;
  canFinish: boolean;
  finishing: boolean;
  finishError: string | null;
  pingError: "transient" | "preview" | "blocked" | "rejected" | null;
  savedStillLocked: boolean;
  retrying: boolean;
  canRetry: boolean;
};

const BASE: Omit<LessonFinishFooterFixture, "label"> = {
  canFinish: false,
  finishing: false,
  finishError: null,
  pingError: null,
  savedStillLocked: false,
  retrying: false,
  canRetry: false,
};

/** Nothing has gone wrong; the member simply has not reached the end yet. */
export const FOOTER_LOCKED: LessonFinishFooterFixture = {
  ...BASE,
  label: "Locked — normal gate copy",
};

/** The server has opened the gate. */
export const FOOTER_UNLOCKED: LessonFinishFooterFixture = {
  ...BASE,
  label: "Unlocked — Finish available",
  canFinish: true,
};

/** Mid-submit. */
export const FOOTER_FINISHING: LessonFinishFooterFixture = {
  ...BASE,
  label: "Finishing — submit in flight",
  canFinish: true,
  finishing: true,
};

/** THE headline case: the final ping was dropped, and there is a way out. */
export const FOOTER_WRITE_FAILED: LessonFinishFooterFixture = {
  ...BASE,
  label: "Write failed (transient) — retry offered",
  pingError: "transient",
  canRetry: true,
};

/** The retry itself in flight. */
export const FOOTER_RETRYING: LessonFinishFooterFixture = {
  ...BASE,
  label: "Retry in flight",
  pingError: "transient",
  canRetry: true,
  retrying: true,
};

/** Accepted retry that still did not open the gate — no button, real instruction. */
export const FOOTER_SAVED_STILL_LOCKED: LessonFinishFooterFixture = {
  ...BASE,
  label: "Retry accepted, gate still shut — no retry button",
  savedStillLocked: true,
};

/** What the owner sees while previewing the course as a student. */
export const FOOTER_PREVIEW: LessonFinishFooterFixture = {
  ...BASE,
  label: "Read-only preview session — designed refusal, no retry",
  pingError: "preview",
  canRetry: true, // a ping DID fail; the button is withheld by failure kind
};

/** A 403 with no read-only tag. */
export const FOOTER_BLOCKED: LessonFinishFooterFixture = {
  ...BASE,
  label: "Blocked (403, untagged) — no retry",
  pingError: "blocked",
  canRetry: true,
};

/** A 4xx rejection. */
export const FOOTER_REJECTED: LessonFinishFooterFixture = {
  ...BASE,
  label: "Rejected (4xx) — no retry",
  pingError: "rejected",
  canRetry: true,
};

/** The completion POST itself failing, on top of an unlocked gate. */
export const FOOTER_FINISH_ERROR: LessonFinishFooterFixture = {
  ...BASE,
  label: "Finish submit failed",
  canFinish: true,
  finishError: "Couldn’t mark this lesson finished — try again.",
};

export const LESSON_FINISH_FOOTER_FIXTURES: LessonFinishFooterFixture[] = [
  FOOTER_LOCKED,
  FOOTER_UNLOCKED,
  FOOTER_FINISHING,
  FOOTER_WRITE_FAILED,
  FOOTER_RETRYING,
  FOOTER_SAVED_STILL_LOCKED,
  FOOTER_PREVIEW,
  FOOTER_BLOCKED,
  FOOTER_REJECTED,
  FOOTER_FINISH_ERROR,
];
