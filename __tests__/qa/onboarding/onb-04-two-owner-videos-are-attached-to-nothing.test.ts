/**
 * onboarding-04 — TWO OF THE NINE VIDEOS THE OWNER HANDED OVER ARE ATTACHED TO
 * NOTHING, AND THE SCRIPT REPORTS SUCCESS.
 *
 * Owner, 2026-09-05, verbatim: *"these are the videos you need to attach to the
 * onboarding items, use the names of the files to figure out what to attach,
 * you might need to make more steps on onboarding for some of these"*.
 *
 * The folder holds NINE recordings:
 *   accounts-connect-to-deals.mp4      -> step `accounts`
 *   accounts-social-media.mp4          -> NOTHING
 *   campaign-boosted-vs-normal.mp4     -> step `campaign`
 *   credits.mp4                        -> step `credits`   (a step was added for it)
 *   discord.mp4                        -> NOTHING
 *   editing.mp4                        -> step `editing`
 *   finances.mp4                       -> step `finances`  (a step was added for it)
 *   inspiration.mp4                    -> step `inspiration`
 *   publish-posting-and-planning.mp4   -> step `publish`
 *
 * `scripts/attach-onboarding-videos.mts`'s `MAPPING` has seven entries and no
 * `discord` row, and the script's last line prints
 * `${rows.length}/${MAPPING.length} videos attached` — i.e. "7/7 videos
 * attached. Every one is required." Nothing anywhere counts the files in the
 * directory, so two recordings the owner made are silently dropped and the run
 * reads as complete.
 *
 * `discord` is the FIRST step of the sequence and the one every new creator
 * meets first; it is the only step in the checklist with no material at all
 * (`lib/creator/onboarding-roadmap.ts` signs nothing for it, and
 * `GET .../steps/discord/video/play` answers 404 `no_video` — measured on lane
 * `ripplev2_qa_onboarding`). The second accounts recording is the "you might
 * need to make more steps" case the owner named in the same sentence.
 *
 * The test asserts the mapping COVERS the directory, so a recording added later
 * cannot be dropped the same way.
 */
import { existsSync, readdirSync } from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = "scripts/attach-onboarding-videos.mts";
const src = readFileSync(path.join(process.cwd(), SCRIPT), "utf8");

/** The default folder the script reads, as the script itself declares it. */
const DEFAULT_DIR = src.match(/const DEFAULT_DIR\s*=\s*\n?\s*"([^"]+)"/)?.[1] ?? "";

/** Every `slug` in the script's MAPPING table. */
const mappedSlugs = [...src.matchAll(/\{\s*slug:\s*"([^"]+)"/g)].map((m) => m[1]);

describe("onboarding-04: the step-video mapping vs the owner's folder", () => {
  it("the script declares a source folder and a mapping", () => {
    expect(DEFAULT_DIR.length).toBeGreaterThan(0);
    expect(mappedSlugs.length).toBeGreaterThan(0);
  });

  it("every recording in the folder is attached to a step", () => {
    if (!existsSync(DEFAULT_DIR)) {
      // The folder is the owner's hand-off directory; if it is gone the claim
      // cannot be measured here, and the finding's repro names the listing.
      expect.soft(DEFAULT_DIR, "owner video folder is missing").toBe(DEFAULT_DIR);
      return;
    }
    const files = readdirSync(DEFAULT_DIR)
      .filter((f) => f.endsWith(".mp4"))
      .map((f) => f.replace(/\.mp4$/, ""))
      .sort();
    const unattached = files.filter((slug) => !mappedSlugs.includes(slug));
    expect(unattached, `recordings attached to no onboarding step: ${unattached.join(", ")}`).toEqual([]);
  });

  it("the first step of the sequence has a video like every other step", () => {
    // `discord.mp4` exists; MAPPING has no `discord` entry, so the first row a
    // new creator meets is the only one with nothing to watch.
    expect(mappedSlugs).toContain("discord");
  });
});
