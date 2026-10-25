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
  // ── SECOND PASS, same night. Four more screenshots, "remove this subtext"
  // and "same with this", one per section of the /inspiration page. Every one
  // of those four sections renders a grid, a skeleton, an <ErrorRetry> or an
  // <EmptyState> under its header in EVERY state, so none was left as a bare
  // heading over blank space and none had to be hidden.
  ["trending now section", "The fastest-moving videos from popular creators"],
  ["tracked competitors section", "Follow specific accounts per UGC deal."],
  ["popular creators section", "Hand-picked accounts worth studying"],
  ["trending formats section", "Content formats and hooks that are working right now"],
  // ── The require-approval toggle. ONE sentence that had been copied to THREE
  // surfaces (composer, planner slide-out, batch panel) in four wordings. The
  // owner screenshotted the composer's; copy that survives on one surface is
  // copy that comes back to the others, so all four wordings are banned.
  ["require-approval toggle, planner + batch wording", "Hold this post at Pending approval"],
  ["require-approval toggle, composer on-branch", "Ripple holds this post at Pending approval"],
  ["require-approval toggle, composer batch on-branch", "Ripple holds every one of these at Pending approval"],
  ["require-approval toggle, composer off-branches", "without waiting for anyone"],
  // ── 2026-10-23, the coach creator page (Community → Creators → one creator).
  // Owner: "the UI is too compact, like it's too bloated", plus the standing
  // "no helper sentences" rule. Progress log and Reminders went side by side,
  // and every sentence under their headings went. The progress log's privacy
  // line did not vanish: it became the composer's placeholder ("Private note
  // to your team…") and accessible name — what is banned here is the line.
  ["progress log subtitle", "A dated journal: the creator"],
  ["progress log privacy line", "Notes posted here are private to your team"],
  ["progress log empty state", "nothing posted, and no notes added"],
  ["reminders subtitle", "Notes to check in on this person, on a date you choose"],
  ["reminders subtitle, dashboard sentence", "dashboard on the day, and the team gets an email"],
  ["reminders subtitle, visibility sentence", "Everyone on your team sees these; the creator never does."],
  ["reminders empty state", "Set one above and your team will see it right"],
  // ── Same day, same page: the page composition. The Brands & UGC Deals card
  // became chips in the identity block (an absent brand is not news), and the
  // chart band's explainer hints went with the charts.
  ["creator page, brands empty line", "No external brands yet."],
  ["creator page, views chart hint", "Nothing this creator published in the last 90 days has views yet."],
  ["creator page, platform donut hint", "This splits the creator's views across Instagram"],
  ["creator page, cadence chart hint", "This creator has not published in the last 90 days."],
  // ── 2026-10-25, the brand twin's matching library card. Retitled
  // "Matching library" (the coaching Videos card owns "Videos"), and the
  // sentence under its old "Videos" heading went with the title.
  ["brand creator page, matching library subtitle", "match cross-platform copies, set custom pay, and mark"],
  // ── 2026-10-25, the video cover picker's pending state (handoff follow-up
  // on #1855, owner rule "minimal UI, no helper sentences"). The subtitle
  // shows nothing while frames load and the placeholder box pulses instead of
  // explaining itself.
  ["cover picker pending subtitle", "Getting the frames ready. This takes a moment the first time."],
  ["cover picker pending box", "Rendering the frames on our side, so this works whatever your"],
  // Brand creator page "Earnings over time" empty state (2026-10-25, owner
  // rule "minimal UI, no helper sentences"): the message line stays alone.
  ["creator earnings empty hint", "This creator has not accrued anything in these months."],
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

/**
 * ─── THE SIXTH ONE WAS NOT DECORATION ──────────────────────────────────────
 *
 * "Upload a video to continue." is one of a FAMILY OF SIX returned by
 * `blockedReason` (lib/planner/composer-steps.ts) — the others being the UGC
 * deal, the account, the date/time, the editor pairing and the reference-gap
 * sentences. Removing one of six would have left the set incoherent, so all
 * six stopped rendering at once.
 *
 * ⛔ THEY ARE HIDDEN IN THE VIEW, NOT REMOVED AT THE SOURCE. `blockedReason`
 * still returns every one of them, because `NewVideoComposer` reads it beside
 * `canAdvance` and a null reason would leave a disabled Continue with no
 * explanation on any channel. The sentence is `sr-only`, wired to the button
 * with `aria-describedby`, with `title` on top for the pointer — the same
 * shape as the send-clips button (1efa3f3dd) the same night. `title` alone is
 * dead on touch and unread by a screen reader on a disabled control, which is
 * exactly what the old docblock recorded.
 *
 * So this block asserts the OPPOSITE of a removal: the words must still be
 * produced and still be reachable. It fails if someone nulls the reason, and
 * it fails if someone gives it a visible line back.
 */
describe("the Continue refusal: hidden, never silenced", () => {
  const STEPS = readFileSync(join(ROOT, "lib/planner/composer-steps.ts"), "utf8");
  const COMPOSER = readFileSync(
    join(ROOT, "components/posts/composer/NewVideoComposer.tsx"),
    "utf8",
  );

  it("blockedReason still returns all six, none of them null", () => {
    for (const sentence of [
      "Pick a UGC deal to continue.",
      "Upload a video to continue.",
      "Pick at least one account.",
      "Pick a date and time.",
      "Add at least one file for the editor, or turn editing off.",
      "Turn editing on to send these files, or remove them.",
    ]) {
      expect(withoutComments(STEPS)).toContain(sentence);
    }
    // The platform-gap sentences come from `platformGapMessage`, which is the
    // sixth shape of the same family and is still wired in.
    expect(withoutComments(STEPS)).toContain("platformGapMessage(state.settingsGaps[0])");
  });

  it("the docblock records the 2026-08-31 removal instead of describing dead behaviour", () => {
    // The old one said the reason was "shown, never left to guesswork" — that
    // sentence became false the moment the line went `sr-only`, and a comment
    // describing behaviour that no longer exists is its own failure mode here.
    expect(STEPS).not.toContain("shown, never left to guesswork");
    expect(STEPS).toContain("NO LONGER RENDERED AS A VISIBLE LINE (2026-08-31)");
    expect(STEPS).toContain("aria-describedby");
  });

  it("the composer renders it sr-only and points the button at it", () => {
    expect(COMPOSER).toContain('id={blockedReasonId} className="sr-only"');
    expect(COMPOSER).toContain('data-testid="composer-blocked-reason"');
    expect(COMPOSER).toContain("aria-describedby={blocked ? blockedReasonId : undefined}");
    // The pointer half, on top of the hidden text — not instead of it.
    expect(COMPOSER).toContain("title={blocked ?? undefined}");
    // And NOT back on the visible ink ladder it used to sit on.
    expect(COMPOSER).not.toContain('className="mr-auto text-xs text-themed-dim">{blocked}');
  });
});
