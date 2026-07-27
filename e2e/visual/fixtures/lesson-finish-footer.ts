/**
 * Visual-verification fixtures — the lesson Finish affordance
 * (components/community/MemberCourseView.tsx `LessonFinishButton` +
 * `LessonFinishStatus`, plus `LessonCompletedPill` for the finished case).
 *
 * Plain prop objects, never a query. The harness renders the REAL exported
 * components against these, so what is captured is the shipping markup rather
 * than a copy that can drift — see e2e/visual/README.md.
 *
 * MOVED UP (owner 2026-07-26): the Finish control now sits beside the lesson
 * title, not in a sticky bottom footer, and is ALWAYS rendered once the
 * lesson isn't finished — grayed out + a hover/focus tooltip when `canFinish`
 * is false, rather than simply absent. `finished` selects the "Completed"
 * pill in place of the button/status entirely, mirroring LessonPlayer's own
 * `finished` branch.
 *
 * `slug` gives each fixture a stable `data-testid` in the harness page so
 * `e2e/visual/capture.ts` can target one instance precisely (e.g. to hover
 * the disabled button and prove the tooltip actually renders).
 */
export type LessonFinishFixture = {
  slug: string;
  label: string;
  finished: boolean;
  canFinish: boolean;
  finishing: boolean;
  finishError: string | null;
  pingError: "transient" | "preview" | "blocked" | "rejected" | null;
  savedStillLocked: boolean;
  retrying: boolean;
  canRetry: boolean;
};

const BASE: Omit<LessonFinishFixture, "slug" | "label"> = {
  finished: false,
  canFinish: false,
  finishing: false,
  finishError: null,
  pingError: null,
  savedStillLocked: false,
  retrying: false,
  canRetry: false,
};

/** Nothing has gone wrong; the member simply has not reached the end yet — the
 *  button is grayed out and non-actionable, with a hover/focus tooltip and the
 *  same reason always visible in plain text underneath (touch has no hover). */
export const FIXTURE_LOCKED: LessonFinishFixture = {
  ...BASE,
  slug: "locked",
  label: "Locked — grayed out, hover/focus for the reason",
};

/** The server has opened the gate. */
export const FIXTURE_UNLOCKED: LessonFinishFixture = {
  ...BASE,
  slug: "unlocked",
  label: "Unlocked — Finish available",
  canFinish: true,
};

/** Mid-submit. */
export const FIXTURE_FINISHING: LessonFinishFixture = {
  ...BASE,
  slug: "finishing",
  label: "Finishing — submit in flight",
  canFinish: true,
  finishing: true,
};

/** Already finished — the Completed pill replaces the control entirely. */
export const FIXTURE_FINISHED: LessonFinishFixture = {
  ...BASE,
  slug: "finished",
  label: "Finished — Completed pill, no button/status",
  finished: true,
  canFinish: true,
};

/** THE headline case: the final ping was dropped, and there is a way out. */
export const FIXTURE_WRITE_FAILED: LessonFinishFixture = {
  ...BASE,
  slug: "write-failed",
  label: "Write failed (transient) — retry offered",
  pingError: "transient",
  canRetry: true,
};

/** The retry itself in flight. */
export const FIXTURE_RETRYING: LessonFinishFixture = {
  ...BASE,
  slug: "retrying",
  label: "Retry in flight",
  pingError: "transient",
  canRetry: true,
  retrying: true,
};

/** Accepted retry that still did not open the gate — no button, real instruction. */
export const FIXTURE_SAVED_STILL_LOCKED: LessonFinishFixture = {
  ...BASE,
  slug: "saved-still-locked",
  label: "Retry accepted, gate still shut — no retry button",
  savedStillLocked: true,
};

/** What the owner sees while previewing the course as a student. */
export const FIXTURE_PREVIEW: LessonFinishFixture = {
  ...BASE,
  slug: "preview",
  label: "Read-only preview session — designed refusal, no retry",
  pingError: "preview",
  canRetry: true, // a ping DID fail; the button is withheld by failure kind
};

/** A 403 with no read-only tag. */
export const FIXTURE_BLOCKED: LessonFinishFixture = {
  ...BASE,
  slug: "blocked",
  label: "Blocked (403, untagged) — no retry",
  pingError: "blocked",
  canRetry: true,
};

/** A 4xx rejection. */
export const FIXTURE_REJECTED: LessonFinishFixture = {
  ...BASE,
  slug: "rejected",
  label: "Rejected (4xx) — no retry",
  pingError: "rejected",
  canRetry: true,
};

/** The completion POST itself failing, on top of an unlocked gate. */
export const FIXTURE_FINISH_ERROR: LessonFinishFixture = {
  ...BASE,
  slug: "finish-error",
  label: "Finish submit failed",
  canFinish: true,
  finishError: "Couldn’t mark this lesson finished — try again.",
};

export const LESSON_FINISH_FIXTURES: LessonFinishFixture[] = [
  FIXTURE_LOCKED,
  FIXTURE_UNLOCKED,
  FIXTURE_FINISHING,
  FIXTURE_FINISHED,
  FIXTURE_WRITE_FAILED,
  FIXTURE_RETRYING,
  FIXTURE_SAVED_STILL_LOCKED,
  FIXTURE_PREVIEW,
  FIXTURE_BLOCKED,
  FIXTURE_REJECTED,
  FIXTURE_FINISH_ERROR,
];
