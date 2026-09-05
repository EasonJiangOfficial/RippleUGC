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
 *  2. THE MAPPING. Seven files, SIX steps, and the owner picked which is which
 *     by filename ("use the names of the files to figure out what to attach").
 *     A slug quietly pointing at the wrong step puts the credits video on the
 *     finances step, which nothing else in the suite would catch.
 *
 *     ⛳ MOVED 2026-09-05, AND THIS CASE IS WHERE THE OWNER'S BUG REPORT IS
 *     PINNED. At the "Set up your UGC deal" row: *"This is the wrong video for
 *     this section. It should be the setup UGC deal video not this one."* And
 *     at the credits row: *"For this step rename it to How boosted versus
 *     normal UGC deals and credits work: have both the credits video and the
 *     boosted video under that."* So `campaign` takes the SET-UP recording,
 *     `accounts` takes none, and `credits` takes TWO — which is also why the
 *     ORDER of the array is asserted below and not just its contents.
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
  // Both of these sit on the renamed `credits` step, boosted FIRST — the
  // owner titled it "How BOOSTED versus normal UGC deals AND credits work",
  // and the title is what a creator reads before they press play.
  ["campaign-boosted-vs-normal", "credits"],
  ["credits", "credits"],
  // The owner's actual bug report: the "Set up your UGC deal" row must play
  // the SET-UP recording. `accounts` is deliberately absent — its own live
  // predicate (a connected account) completes it.
  ["accounts-connect-to-deals", "campaign"],
  ["inspiration", "inspiration"],
  ["editing", "editing"],
  ["finances", "finances"],
  ["publish-posting-and-planning", "publish"],
];

describe("scripts/attach-onboarding-videos.mts", () => {
  it("refuses a database that is not local", () => {
    expect(SRC).toContain("localhost|127");
    expect(SRC).toContain("process.exit(1)");
  });

  it("maps each of the seven recordings to the step the owner named, in order", () => {
    const found = [...SRC.matchAll(/slug:\s*"([^"]+)",\s*stepId:\s*"([^"]+)"/g)].map(
      (m) => [m[1], m[2]] as [string, string],
    );
    expect(found).toEqual(EXPECTED);
  });

  it("clears the steps that must end up carrying nothing", () => {
    // Without this the script only ever ADDS. `accounts` held
    // accounts-connect-to-deals before the owner's correction, so a re-run that
    // never cleared would leave the wrong video on it forever.
    expect(SRC).toMatch(/const NO_LESSONS = \[[^\]]*"accounts"/);
  });

  it("writes the ordered lessonIds, never the legacy single lessonId", () => {
    // `stepLessonIds` reads `lessonIds` first, so a script still writing the
    // one-lesson field would silently win on a step it had already converted.
    expect(SRC).toContain("lessonIds: ids");
    expect(SRC).not.toMatch(/lessonId:\s*lesson\.id/);
  });

  it("uses the admin upload's own key builder, never a new prefix", () => {
    expect(SRC).toContain("lessonUploadKey");
    expect(SRC).not.toMatch(/`onboarding-videos\//);
  });

  it("marks the already web-sane files so the transcoder leaves them alone", () => {
    expect(SRC).toContain('videoTranscodeStatus: "SKIPPED"');
  });
});
