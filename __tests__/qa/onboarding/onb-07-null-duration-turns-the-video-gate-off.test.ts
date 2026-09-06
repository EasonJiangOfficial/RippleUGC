/**
 * onboarding-07 — A LESSON WITH NO `durationSec` TURNS THE "WATCH IT TO THE END"
 * GATE OFF COMPLETELY, AND THE ATTACH SCRIPT PRODUCES THAT STATE SILENTLY.
 *
 * `canFinishLesson` (lib/community/courses.ts) ends:
 *
 *     if (lesson.durationSec && lesson.durationSec > 0) {
 *       return progress.maxPositionSec >= lesson.durationSec - VIDEO_END_TOLERANCE_SEC;
 *     }
 *     return progress.maxPositionSec > 0;      // <- no denominator, so: any ping
 *
 * The fallback is documented and argued for in that file ("strictly better than
 * allowing a finish with no evidence of playback at all") and is claimed to be
 * "currently DEAD CODE in production … of 36 lessons, 11 carry a video and ZERO
 * of them have a null durationSec". The roadmap step videos are a NEW population
 * that measurement predates, and their writer can produce exactly that state:
 *
 *   scripts/attach-onboarding-videos.mts
 *     const durationSec = probeDurationSec(file);   // null if ffprobe is
 *                                                   // missing OR throws
 *     await db.lesson.update({ …, data: { …, durationSec, … } });
 *
 * `durationSec` is written UNCONDITIONALLY on every run, so a re-run on a box
 * without `/opt/homebrew/bin/ffprobe` (or one file ffprobe chokes on) also
 * OVERWRITES a previously-probed value with null. The script prints `?` in the
 * duration column and still reports "7/7 videos attached. Every one is
 * required." Nothing refuses, and nothing else in the tree reads the column, so
 * the only symptom is that the gate stops gating.
 *
 * Measured on lane `ripplev2_qa_onboarding` (WORKER_ROLES: none), as
 * `roadmap-manual@qa.ripple.local`, after `UPDATE Lesson SET durationSec = NULL`
 * on the step's lesson:
 *
 *   GET  .../steps/campaign/video/play      -> {"durationSec":null,"required":true,…}
 *   POST .../steps/campaign/video/progress  {"positionSec":1}
 *                                           -> {"maxPositionSec":1,"canFinish":true}
 *   POST .../steps/campaign/video/finish    -> 200 {"finished":true}
 *
 * One request at playhead 1 finished the step. The video may be ten minutes
 * long; the server never asked.
 *
 * Owner, 2026-09-04: *"Make it mandatory for them to watch it … If it just
 * reaches the end then you can just complete the video."* A step whose lesson
 * carries no duration cannot answer "did it reach the end", so it must not be
 * asserted `required: true` — either the writer must refuse to attach a video it
 * could not measure, or `stepVideo()` must not mark such a step required.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canFinishLesson } from "@/lib/community/courses";

const script = readFileSync(
  path.join(process.cwd(), "scripts/attach-onboarding-videos.mts"),
  "utf8",
);

describe("onboarding-07: a step video with no measured duration", () => {
  it("is not finishable from a single one-second ping", () => {
    const lesson = {
      videoPath: "community-courses/org/lesson/uuid.mp4",
      videoRenditionPath: null,
      pdfPath: null,
      textContent: null,
      durationSec: null,
    } as never;
    const afterOnePing = {
      finished: false,
      lastPositionSec: 1,
      maxPositionSec: 1,
      updatedAt: new Date(),
    };
    expect(canFinishLesson(lesson, afterOnePing)).toBe(false);
  });

  it("cannot be produced by the attach script without a refusal", () => {
    // `probeDurationSec` may return null; today that null is written straight
    // into the lesson (and over a good value on a re-run). The script must
    // refuse to attach — or refuse to mark required — what it could not measure.
    const writesUnconditionally = /const durationSec = probeDurationSec\(file\);[\s\S]{0,600}?durationSec,/.test(
      script,
    );
    expect(
      writesUnconditionally,
      "attach-onboarding-videos.mts writes probeDurationSec()'s null into Lesson.durationSec with no guard",
    ).toBe(false);
  });
});
