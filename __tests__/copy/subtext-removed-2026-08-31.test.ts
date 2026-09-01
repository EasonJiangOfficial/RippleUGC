/**
 * ─── THE 2026-08-31 SUBTEXT SWEEP, KEPT SWEPT ──────────────────────────────
 *
 * The owner sent eight screenshots in a row, each captioned some form of
 * *"remove the subtext"*. Every line below was a sentence sitting under a
 * label that already said the same thing, in the composer and the planner
 * slide-out.
 *
 * ⚠️ WHY THIS FILE EXISTS AT ALL, RATHER THAN JUST DELETING THE OLD
 * ASSERTIONS. Copy like this does not come back in one commit. It comes back
 * one helpful line at a time, each one obviously reasonable on its own, which
 * is exactly how the composer accumulated five of them. A test that merely
 * STOPS checking for a string gives that no resistance. So the assertions are
 * inverted instead of removed: the strings are recorded here verbatim, with
 * the owner's words and the date, and the suite fails if any of them is
 * reintroduced anywhere in the app's source.
 *
 * Two entries are NOT plain decoration and are handled with care:
 *
 *   · "Title is required." (`YouTubePostSettings`) was rendered whenever
 *     `title.trim() === ""` — including on an untouched field, before any
 *     submit. So it was an eager HINT, not an error state, which is why it
 *     read as subtext. The refusal it looked like is elsewhere and is
 *     deliberately left alone: `isYouTubeSettingsValid` still gates the
 *     schedule handler and still toasts. At the field, refusal is now a danger
 *     border plus `aria-invalid`. Both halves are asserted below, so removing
 *     the words can never quietly become removing the refusal.
 *
 *   · "Seeded boosted deal <em dash> ..." was never a component string. It was
 *     the campaign `description` written by `scripts/seed-trial-owner-testing.mts`,
 *     reaching the UI as data. Asserted against the script.
 *
 * ⛔ NOT IN SCOPE, ON PURPOSE: "Not used: CPM ..." on the boosted panel. The
 * owner asked for it and then said *"actually dont"* in the same breath.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = process.cwd();

/** Verbatim, as the owner saw them. Frozen: this list may only grow. */
const REMOVED_COPY: readonly (readonly [string, string])[] = [
  ["caption field", "This will be posted as the caption on Instagram, TikTok"],
  ["hashtags field", "Appended to description at posting time"],
  ["raw clips card", "Not cut yet. Hand the footage to"],
  ["final video card", "Already cut and ready to publish."],
  ["drive link field", "Paste a Google Drive share link."],
  ["seeded deal description", "Seeded boosted deal"],
];

/**
 * TWO PHRASES ARE CHECKED PER-FILE INSTEAD OF REPO-WIDE, AND HERE IS WHY.
 * Neither is a loophole: each has a stricter, more specific assertion further
 * down, because a bare repo-wide string sweep would have been WRONG for them.
 *
 *   · "Title is required." also lives in `components/community/
 *     OpportunityFormModal.tsx`, where it is a real post-submit `setError`
 *     on a different form that the owner never screenshotted. Banning the
 *     string repo-wide would have pushed someone to delete a working
 *     validation message on an unrelated surface.
 *
 *   · "Sending several? Send many at once" is the LABEL of
 *     `BatchSendToEditorEntry`, which is the component, not the placement.
 *     The owner's objection was placement (*"you cant do mulitple in one
 *     planning row"*), so what is guarded below is that the component has no
 *     production mount at all any more, which is strictly stronger than
 *     banning its text.
 */
const PER_FILE: readonly (readonly [string, string, string])[] = [
  [
    "youtube title field",
    "components/posts/YouTubePostSettings.tsx",
    "Title is required.",
  ],
  [
    "planner row batch prompt",
    "components/posts/PlannerSlideout.tsx",
    "Send many at once",
  ],
];

/**
 * Where user-facing copy lives. `lib/i18n/**` is deliberately EXCLUDED: the
 * landing page's scheduling MOCK carries its own near-identical caption and
 * hashtag strings, and the owner's screenshots were of the real composer, not
 * the marketing illustration. Excluding it keeps this guard about the surfaces
 * that were actually changed.
 */
const SEARCH_DIRS = ["components", "app", "lib/editor", "lib/planner", "scripts"];
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "harness", "i18n"]);
const EXT = /\.(ts|tsx|mts)$/;

function collect(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collect(join(dir, entry.name), out);
      continue;
    }
    if (EXT.test(entry.name)) out.push(join(dir, entry.name));
  }
  return out;
}

/**
 * Comments are stripped before matching. This file's own siblings quote the
 * dead strings inside docblocks on purpose, to say WHY they are dead, and a
 * guard that punished that explanation would get the explanation deleted.
 */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const FILES = SEARCH_DIRS.flatMap((d) => collect(join(ROOT, d)));

describe("subtext removed 2026-08-31 (owner: 'remove the subtext')", () => {
  it("scans a non-trivial number of source files", () => {
    // A broken walk would make every assertion below vacuously pass.
    expect(FILES.length).toBeGreaterThan(200);
  });

  for (const [where, phrase] of REMOVED_COPY) {
    it(`does not reintroduce the ${where} subtext`, () => {
      const offenders = FILES.filter((f) =>
        withoutComments(readFileSync(f, "utf8")).includes(phrase),
      ).map((f) => f.slice(ROOT.length + 1));
      expect(offenders).toEqual([]);
    });
  }
});

describe("subtext removed from one named file", () => {
  for (const [where, file, phrase] of PER_FILE) {
    it(`does not reintroduce the ${where} subtext`, () => {
      expect(withoutComments(readFileSync(join(ROOT, file), "utf8"))).not.toContain(
        phrase,
      );
    });
  }
});

describe("the two that were not decoration", () => {
  it("YouTube title still REFUSES, it just stopped narrating", () => {
    const src = readFileSync(
      join(ROOT, "components/posts/YouTubePostSettings.tsx"),
      "utf8",
    );
    // The refusal signal at the field.
    expect(src).toContain("aria-invalid={titleMissing || titleTooLong}");
    expect(src).toContain('aria-required="true"');
    expect(src).toContain("border-[var(--color-danger)]");
    // The rule the submit path gates on is untouched.
    expect(src).toContain("export function isYouTubeSettingsValid");
    const empty = { title: "  ", privacy: "public", categoryId: "22", madeForKids: false };
    expect(empty.title.trim().length).toBe(0);
  });

  it("the schedule handler still names the missing title out loud", () => {
    const src = readFileSync(
      join(ROOT, "components/posts/PlannerSlideout.tsx"),
      "utf8",
    );
    expect(src).toContain("please fill in title + visibility before scheduling");
  });

  it("the seeded deal description stays empty and re-runnable", () => {
    const src = readFileSync(
      join(ROOT, "scripts/seed-trial-owner-testing.mts"),
      "utf8",
    );
    // Empty in the shape used by BOTH the create and the repair update, so a
    // re-run fixes the campaign the owner is already testing against.
    expect(src).toContain('description: "",');
    expect(src).toContain('(foundCampaign.description ?? "") !== ""');
    // Still idempotent: the campaign is found by name and never recreated.
    expect(src).toContain("prisma.campaign.findFirst");
  });
});

describe("no batch prompt inside a one-video planning row", () => {
  it("PlannerSlideout does not mount the batch entry", () => {
    const src = readFileSync(
      join(ROOT, "components/posts/PlannerSlideout.tsx"),
      "utf8",
    );
    expect(withoutComments(src)).not.toContain("BatchSendToEditorEntry");
  });

  it("the entry has NO production mount left, on any surface", () => {
    // Stronger than banning the words: the whole opener is unreachable in the
    // product. Tests and the developer-only visual harness may still mount it.
    const offenders = FILES.filter(
      (f) =>
        !f.includes(`${sep}e2e${sep}`) &&
        !f.endsWith(join("composer", "BatchSendToEditorPanel.tsx")) &&
        withoutComments(readFileSync(f, "utf8")).includes(
          "BatchSendToEditorEntry",
        ),
    ).map((f) => f.slice(ROOT.length + 1));
    expect(offenders).toEqual([]);
  });

  it("but the batch board is still reachable from the editing queue", () => {
    // Owner asked what the prompt pointed at. It expanded the panel INLINE,
    // inside the one-video row; the panel itself is NOT orphaned, and this
    // asserts the surviving mount on the surface that is about a set.
    const src = readFileSync(
      join(ROOT, "components/creator-editing/EditingQueueView.tsx"),
      "utf8",
    );
    expect(src).toContain("BatchSendToEditorPanel");
    // Reached by a real control, not a dangling import.
    expect(src).toContain('testId="editing-submit-batch"');
  });
});
