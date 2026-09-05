/**
 * A source guard over scripts/attach-onboarding-videos.mts.
 *
 * The script itself cannot be imported by a test: it is a top-level-await
 * program that opens a Prisma client and an S3 client the moment it loads. What
 * IS worth pinning are the two properties that make it safe to keep in the repo
 * at all, and both are one deletion away from being gone with no other symptom:
 *
 *  1. THE LOCALHOST REFUSAL. It uploads to the PRODUCTION media bucket and
 *     rewrites the live creator roadmap. Losing the guard turns a stray run in
 *     the wrong shell into a production write.
 *  2. THE MAPPING. Nine recordings over EIGHT steps, and the owner picked which
 *     is which by filename ("use the names of the files to figure out what to
 *     attach"). A slug quietly pointing at the wrong step puts the credits
 *     video on the finances step, which nothing else in the suite would catch.
 *
 *     ⛳ MOVED TWICE ON 2026-09-05, AND THIS CASE IS WHERE THE OWNER'S BUG
 *     REPORT IS PINNED. At the "Set up your UGC deal" row: *"This is the wrong
 *     video for this section. It should be the setup UGC deal video not this
 *     one."* And at the credits row: *"For this step rename it to How boosted
 *     versus normal UGC deals and credits work: have both the credits video and
 *     the boosted video under that."* So `campaign` takes the SET-UP recording
 *     and `credits` takes TWO — which is why the ORDER of the array is asserted
 *     below and not just its contents.
 *
 *     ⛔ AND THEN AT 13:50 THE OWNER HANDED OVER TWO MORE RECORDINGS, one per
 *     step that had none: *"use this video for the discord step on onboarding"*
 *     and *"use this video for the connecting social media accounts"*. THIS
 *     FILE DID NOT MOVE WITH THEM and went red on `main`'s own gate — it still
 *     demanded seven rows and an `accounts` entry in `NO_LESSONS`, which is the
 *     list that CLEARS a step. Left standing, the honest way to make it green
 *     again was to delete the two videos the owner had just asked for. Both
 *     files are on disk (`discord.mp4` 13:30, `accounts-social-media.mp4`
 *     14:07) and both lessons are already uploaded by hand, so the ruling is
 *     the recordings and this guard is what moved.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// process.cwd(), like every other source guard here — a `--root` pointed at a
// different worktree would otherwise audit a tree nobody is editing.
const SRC = fs.readFileSync(
  path.join(process.cwd(), "scripts/attach-onboarding-videos.mts"),
  "utf8",
);

/**
 * [slug, step] IN ARRAY ORDER. An ARRAY and not a map, because a step may now
 * carry more than one recording and the order it lists them in is BEHAVIOUR:
 * the second lesson on a step is locked until the first is finished.
 */
const EXPECTED: [string, string][] = [
  // 13:50: *"use this video for the discord step on onboarding"*.
  ["discord", "discord"],
  // Both of these sit on the renamed `credits` step, boosted FIRST — the
  // owner titled it "How BOOSTED versus normal UGC deals AND credits work",
  // and the title is what a creator reads before they press play.
  ["campaign-boosted-vs-normal", "credits"],
  ["credits", "credits"],
  // The owner's actual bug report: the "Set up your UGC deal" row must play
  // the SET-UP recording, not the boosted one it was showing.
  ["accounts-connect-to-deals", "campaign"],
  // 13:50: *"use this video for the connecting social media accounts"*. This
  // SUPERSEDES the 11:47 shape, in which `accounts` carried nothing and was
  // completed by its own live predicate alone. The predicate is unchanged; the
  // step simply has a video to watch on the way.
  ["accounts-social-media", "accounts"],
  ["inspiration", "inspiration"],
  ["editing", "editing"],
  ["finances", "finances"],
  ["publish-posting-and-planning", "publish"],
];

/** Every step in the roadmap, in the post-2026-09-05 order. */
const ALL_STEP_IDS = [
  "discord",
  "credits",
  "campaign",
  "accounts",
  "inspiration",
  "editing",
  "finances",
  "publish",
];

describe("scripts/attach-onboarding-videos.mts", () => {
  it("refuses a database that is not local", () => {
    expect(SRC).toContain("localhost|127");
    expect(SRC).toContain("process.exit(1)");
  });

  it("maps each of the nine recordings to the step the owner named, in order", () => {
    const found = [...SRC.matchAll(/slug:\s*"([^"]+)",\s*stepId:\s*"([^"]+)"/g)].map(
      (m) => [m[1], m[2]] as [string, string],
    );
    expect(found).toEqual(EXPECTED);
  });

  it("leaves NO step without a video — the drift this file failed to catch", () => {
    // ⛳ THE STRONGER PIN, and the reason it is here. The array above went stale
    // by two entries without anything saying which steps were affected. A step
    // silently dropping out of MAPPING is exactly the failure that reads as
    // "the video thing not appearing in onboarding", so it gets its own case:
    // every step the roadmap has must be named by at least one recording.
    const mapped = new Set(
      [...SRC.matchAll(/stepId:\s*"([^"]+)"/g)].map((m) => m[1]),
    );
    expect([...mapped].sort()).toEqual([...ALL_STEP_IDS].sort());
  });

  it("keeps the CLEARING mechanism even while the list is empty", () => {
    // Without this loop the script only ever ADDS, and a stale attachment
    // survives every re-run — which is how `campaign` kept playing the boosted
    // video after the owner said it was the wrong one.
    //
    // ⚠️ THE LIST ITSELF IS EMPTY NOW, ON PURPOSE. It held
    // `["accounts", "discord"]`, and clearing is what it does, so once the
    // owner supplied a recording for each of those two steps the next run
    // would have DELETED both. Emptying the list is the fix; deleting the loop
    // would not be.
    expect(SRC).toMatch(/const NO_LESSONS = \[\s*\]/);
    expect(SRC).toContain("for (const stepId of NO_LESSONS)");
    expect(SRC).toMatch(/lessonId:\s*_legacy,\s*lessonIds:\s*_ids/);
  });

  it("writes BOTH lesson keys, the singular being the head of the list", () => {
    // ⛳ MOVED 2026-09-05. This demanded the legacy `lessonId` never be written,
    // and writing `lessonIds` alone was then measured to WIPE EVERY ONBOARDING
    // VIDEO: this script runs from `wip/roadmap-course-page` against the same
    // local database the owner's `v2/catchup` server reads, and that branch's
    // `parseCreatorRoadmapOverrides` understands only `lessonId: string`. It
    // dropped the whole blob. One database, two branches, two parsers.
    //
    // Safe on this branch because `stepLessonIds` reads `lessonIds` FIRST (see
    // its own case in onboarding-roadmap-sequence.test.ts), so the singular can
    // only ever be the fallback a one-lesson reader sees.
    expect(SRC).toMatch(/lessonIds:\s*ids,\s*lessonId:\s*ids\[0\]/);
  });

  it("uses the admin upload's own key builder, never a new prefix", () => {
    expect(SRC).toContain("lessonUploadKey");
    expect(SRC).not.toMatch(/`onboarding-videos\//);
  });

  it("marks the already web-sane files so the transcoder leaves them alone", () => {
    expect(SRC).toContain('videoTranscodeStatus: "SKIPPED"');
  });
});
