/**
 * A source guard over scripts/attach-welcome-video.mts.
 *
 * The script cannot be imported by a test: it is a top-level-await program that
 * opens a Prisma client and an S3 client the moment it loads. What IS worth
 * pinning are the properties that make it safe to keep in the repo, each of
 * them one deletion away from being gone with no other symptom:
 *
 *  1. THE LOCALHOST REFUSAL. It uploads to the PRODUCTION media bucket and
 *     rewrites the live creator roadmap. Losing the guard turns a stray run in
 *     the wrong shell into a production write.
 *  2. THE RE-UPLOAD SKIP. The welcome video is ~89 MB. A run that minted a new
 *     key every time would strand one of those per run in the bucket, and
 *     agents cannot delete S3 objects to clean up after it.
 *  3. THE NON-NULL DURATION WRITE. `durationSec: null` from a box without
 *     ffprobe must never overwrite a value a previous run measured.
 *
 * ⛳ REPLACES attach-onboarding-videos.test.ts. That file pinned a nine-row
 * MAPPING over eight steps and a `NO_LESSONS` clearing list, both of which are
 * gone with the step videos (owner, 2026-09-16: *"get rid of all the other
 * onboarding videos"*). It is deleted rather than relaxed: every case in it
 * asserted behaviour the product no longer has.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// process.cwd(), like every other source guard here — a `--root` pointed at a
// different worktree would otherwise audit a tree nobody is editing.
const SRC = fs.readFileSync(
  path.join(process.cwd(), "scripts/attach-welcome-video.mts"),
  "utf8",
);

describe("scripts/attach-welcome-video.mts", () => {
  it("refuses a database that is not local", () => {
    expect(SRC).toContain("localhost|127");
    expect(SRC).toContain("process.exit(1)");
  });

  it("writes welcomeLessonId, and no per-step lesson fields", () => {
    expect(SRC).toMatch(/welcomeLessonId:\s*lesson\.id/);
    // Field writes, not comments. The script may NAME the old keys while
    // explaining that it does not write them.
    expect(SRC).not.toMatch(/lessonIds\s*:/);
    expect(SRC).not.toMatch(/optionalVideoSteps\s*:/);
  });

  it("finds the lesson by title, so a re-run does not mint a second one", () => {
    expect(SRC).toContain("WELCOME_LESSON_TITLE");
    expect(SRC).toMatch(/findFirst\(\{[\s\S]*?title: WELCOME_LESSON_TITLE/);
  });

  it("skips the upload when storage already holds these exact bytes", () => {
    // 89 MB per run, into the production media bucket, with no delete path.
    expect(SRC).toContain("headObject");
    expect(SRC).toMatch(/head\.contentLength !== bytes/);
  });

  it("never writes a null duration over a measured one", () => {
    expect(SRC).toMatch(/durationSec === null \? \{\} : \{ durationSec \}/);
  });

  it("uses the admin upload's own key builder, never a new prefix", () => {
    expect(SRC).toContain("lessonUploadKey");
    expect(SRC).not.toMatch(/`onboarding-videos\//);
  });

  it("marks the already web-sane file so the transcoder leaves it alone", () => {
    expect(SRC).toContain('videoTranscodeStatus: "SKIPPED"');
  });
});
