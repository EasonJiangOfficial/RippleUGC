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
 *  2. THE MAPPING. Seven files, seven steps, and the owner picked which is
 *     which by filename ("use the names of the files to figure out what to
 *     attach"). A slug quietly pointing at the wrong step puts the credits
 *     video on the finances step, which nothing else in the suite would catch.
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

/** slug → the step it belongs to. The owner's own filenames. */
// ⬅️ SEVEN BECAME EIGHT, 2026-09-05, AND THAT IS THE FIX (onboarding stream).
// The owner handed over a Discord recording — *"/Users/easonjiangabc/Desktop/
// Discord.mp4 use this video for the discord step on onboarding"* — and the
// mapping table had no entry for it, so the file sat in the directory attached
// to no step and the Discord step kept its placeholder. The script now refuses
// outright when a recording maps to nothing, which is why a missing row here is
// fatal rather than silent.
const EXPECTED: Record<string, string> = {
  discord: "discord",
  "campaign-boosted-vs-normal": "campaign",
  "accounts-connect-to-deals": "accounts",
  inspiration: "inspiration",
  editing: "editing",
  credits: "credits",
  finances: "finances",
  "publish-posting-and-planning": "publish",
};

describe("scripts/attach-onboarding-videos.mts", () => {
  it("refuses a database that is not local", () => {
    expect(SRC).toContain("localhost|127");
    expect(SRC).toContain("process.exit(1)");
  });

  it("maps each of the eight recordings to the step the owner named", () => {
    const found = Object.fromEntries(
      [...SRC.matchAll(/slug:\s*"([^"]+)",\s*stepId:\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]),
    );
    expect(found).toEqual(EXPECTED);
  });

  it("uses the admin upload's own key builder, never a new prefix", () => {
    expect(SRC).toContain("lessonUploadKey");
    expect(SRC).not.toMatch(/`onboarding-videos\//);
  });

  it("marks the already web-sane files so the transcoder leaves them alone", () => {
    expect(SRC).toContain('videoTranscodeStatus: "SKIPPED"');
  });
});
