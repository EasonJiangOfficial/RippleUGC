/**
 * ONE STATE, ONE NAME.
 *
 * Owner, 2026-08-28, holding two screenshots of the SAME job taken in the same
 * moment: *"The component says 'delivered' while the slide out says 'in
 * progress'. Why do these contradict each other? All this UI looks
 * inconsistent."*
 *
 * WHY THIS GUARD EXISTS. `components/editor/EditorMarketplaceBoard.tsx`
 * answered "what state is this job in?" THREE separate times:
 *
 *   · `DeliveredRow` built its chip inline — `Delivered ${shortDate(...)}`;
 *   · `LapsedRow` read a private module-local `LAPSE_META` table;
 *   · `EditorJobSlideout` had no status notion AT ALL. It picked a deadline
 *     pill on a binary (`status === "AVAILABLE" ? claim : deliver`), so a
 *     DELIVERED job got the delivery clock, that clock had already been
 *     cleared, and the countdown's honest label for a null clock — "In
 *     progress" — landed on a job the card correctly called Delivered.
 *
 * Nothing reconciled the three, and nothing could: they never referred to each
 * other. `lib/editor/editor-request-state-meta.ts` is now the one table, and
 * this guard makes bypassing it a red test rather than a matter of the next
 * author remembering. It is the same defect class as
 * `view-freeze-days-single-source.guard.test.ts` (one number, four hand-written
 * answers), PR #1484 (six routes hand-writing a tenant filter) and the private
 * compact-number ladders retired in #1563-#1566: one fact, several hand-written
 * spellings, no reconciler.
 *
 * ⚠️ THIS GUARD DOES NOT POLICE LIFECYCLE. The `EditRequest.status` column is
 * still the four values AVAILABLE / CLAIMED / DELIVERED / CANCELLED, and the
 * DTO's WITHDRAWN / TIMED_OUT_* variants are untouched. Presentation only.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  EDITOR_REQUEST_STATE_META,
  type EditorRequestState,
} from "@/lib/editor/editor-request-state-meta";
import { marketplace } from "@/lib/i18n/en/marketplace";
import { jobs } from "@/lib/i18n/en/jobs";

const ROOT = process.cwd();
const SCAN_DIRS = ["lib", "app", "components", "worker"];
const SKIP_DIRS = new Set(["node_modules", ".next", "dist", "build", ".git"]);

/** The ONE module allowed to declare an editor-facing status label. */
const OWNER = join("lib", "editor", "editor-request-state-meta.ts");

/**
 * The other files a label string may legitimately appear in, each for a stated
 * reason. This list is a LAST RESORT: the fix for a new offender is to import
 * the shared meta, never to grow this array.
 *
 *   lib/i18n/en/marketplace.ts
 *     The translation catalogue. It holds the SAME English strings so the
 *     pending board-i18n migration has somewhere to land, and the last test in
 *     this file asserts the two agree CHARACTER FOR CHARACTER — so this is a
 *     mirror with a check on it, not a second source.
 *
 *   lib/editing/jobs-list.ts
 *     The OTHER editing lane (`EditingJob` / `ScheduledPost`, not
 *     `EditRequest`). It is its own single source, for its own state machine,
 *     and its `EDITOR_STATE_LABEL` deliberately says "You are editing" too —
 *     one product, one voice for the same idea in two lanes. Sharing the words
 *     is the point; what must not happen is either lane forking against
 *     ITSELF, which is what the rest of this file prevents.
 *
 *   lib/i18n/en/jobs.ts
 *     Added 2026-08-28, when the owner widened the editor translation to
 *     *"everything, pages, navbar items, across all editor side surfaces"*.
 *     `lib/editing/jobs-list.ts` is PURE and shared with the creator planner,
 *     so it cannot hold a `t`; it now exports a catalogue KEY per label and
 *     reads its own English back out of this file, which makes the catalogue
 *     the single source rather than a second one. Same standing as
 *     marketplace.ts above, and pinned by the same character-for-character
 *     assertion in the last test below.
 */
const ALLOWED = new Set([
  join("lib", "i18n", "en", "marketplace.ts"),
  join("lib", "editing", "jobs-list.ts"),
  join("lib", "i18n", "en", "jobs.ts"),
]);

/**
 * The labels distinctive enough to scan for as literals. "Delivered" and
 * "Cancelled" are deliberately NOT here: they are ordinary English that
 * appears in toasts, emails and prose all over this repo, and a guard that
 * fires on them would be turned off within a week. The four multi-word labels
 * below only ever mean this one thing, which is what makes them a real net.
 */
const DISTINCTIVE: EditorRequestState[] = [
  "AVAILABLE",
  "CLAIMED",
  "CLAIM_TIMEOUT",
  "DELIVERY_TIMEOUT",
];

/**
 * A SECOND state→label table being declared anywhere in the editor lane. This
 * is the shape the bug actually took — `LAPSE_META` was a perfectly reasonable
 * looking private `Record` — so the name pattern is caught directly rather
 * than only its contents.
 */
const SECOND_TABLE =
  /\b(?:const|let|var)\s+[A-Z_]*(?:LAPSE|STATUS|STATE)_(?:META|LABEL|COPY)[A-Z_]*\s*[:=]/;

/**
 * `EscalationInbox.tsx` declares a `STATUS_LABEL` for `EscalationStatus` — the
 * ADMIN triage queue's own states (open / acknowledged / resolved), a different
 * machine that shares none of these values. It is named here rather than
 * excluded by a cleverer regex, because a regex that could tell the two apart
 * would also stop catching the next `LAPSE_META`.
 */
const LANE_ALLOWED = new Set([join("components", "editor", "EscalationInbox.tsx")]);

/** Where a marketplace status could plausibly be re-spelled. */
const LANE_DIRS = [
  join("components", "editor"),
  join("components", "editing"),
  join("app", "editor"),
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) sourceFiles(join(dir, e.name), out);
    } else if (/\.(ts|tsx)$/.test(e.name)) {
      out.push(join(dir, e.name));
    }
  }
  return out;
}

describe("an editor-facing job status has exactly one name", () => {
  const files = SCAN_DIRS.flatMap((d) => sourceFiles(join(ROOT, d))).map((f) =>
    relative(ROOT, f),
  );

  it("scans a non-trivial number of source files (the walk itself works)", () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it("no module outside the shared meta writes a status label as a literal", () => {
    const offenders: string[] = [];

    for (const rel of files) {
      const key = rel.split(sep).join(sep);
      if (key === OWNER || ALLOWED.has(key)) continue;
      const src = readFileSync(join(ROOT, rel), "utf8");
      for (const state of DISTINCTIVE) {
        const label = EDITOR_REQUEST_STATE_META[state].label;
        if (src.includes(label)) offenders.push(`${rel}  →  "${label}"`);
      }
    }

    expect(
      offenders,
      "These modules spell an editor-facing job status by hand instead of " +
        "printing `statusChipLabel()` from lib/editor/editor-request-state-meta.ts. " +
        "A hand-written copy is how the card came to say 'Delivered' while the " +
        "slide-out said 'In progress' about the same row:\n" +
        offenders.map((o) => `  - ${o}`).join("\n"),
    ).toEqual([]);
  });

  it("no surface in the editor lane declares a second state→label table", () => {
    const laneFiles = files.filter((rel) =>
      LANE_DIRS.some((d) => rel.startsWith(d + sep)),
    );

    expect(laneFiles.length).toBeGreaterThan(20);

    const offenders = laneFiles
      .filter((rel) => !LANE_ALLOWED.has(rel))
      .filter((rel) => SECOND_TABLE.test(readFileSync(join(ROOT, rel), "utf8")));

    expect(
      offenders,
      "These surfaces declare their own status/lapse label table. That is the " +
        "exact shape the original defect took (a private `LAPSE_META` in " +
        "EditorMarketplaceBoard.tsx). Add the state to " +
        "lib/editor/editor-request-state-meta.ts and read it:\n" +
        offenders.map((o) => `  - ${o}`).join("\n"),
    ).toEqual([]);
  });

  it("the shared meta really does own the labels, and every state has one", () => {
    const src = readFileSync(join(ROOT, OWNER), "utf8");
    expect(src).toMatch(/const\s+EDITOR_REQUEST_STATE_META\s*:/);

    for (const [state, meta] of Object.entries(EDITOR_REQUEST_STATE_META)) {
      expect(meta.label.trim(), `${state} has no label`).not.toBe("");
      // Design-token tones only — never a raw hex, never the reserved accent.
      expect(meta.tone, `${state} uses a raw colour`).not.toMatch(/#[0-9a-f]{3,8}/i);
      expect(meta.tone, `${state} borrows the action accent`).not.toContain(
        "--color-primary",
      );
    }
  });

  it("only AVAILABLE and CLAIMED are live, so only they may wear a countdown", () => {
    // THE half that fixes the owner's report. A countdown asserts that a clock
    // still decides something; a delivered or lapsed job has none left, and a
    // surface that renders one anyway prints "In progress" over finished work.
    const live = Object.entries(EDITOR_REQUEST_STATE_META)
      .filter(([, m]) => m.live)
      .map(([s]) => s)
      .sort();
    expect(live).toEqual(["AVAILABLE", "CLAIMED"]);

    for (const [state, meta] of Object.entries(EDITOR_REQUEST_STATE_META)) {
      // A dead state must not name a clock either — that field is what a
      // surface would reach for next.
      expect(meta.live ? meta.clock !== null : meta.clock === null, state).toBe(
        true,
      );
    }
  });

  it("the translation catalogue mirrors the shared labels character for character", () => {
    // The board still prints English directly; the `marketplace` namespace is
    // staged for the i18n migration. Two English copies is precisely the
    // condition that produced this bug, so they are pinned to each other until
    // the board reads the catalogue and one of them can be deleted.
    expect(marketplace["delivered.badge"]).toBe(
      EDITOR_REQUEST_STATE_META.DELIVERED.label,
    );
    expect(marketplace["delivered.on"]).toBe(
      `${EDITOR_REQUEST_STATE_META.DELIVERED.label} {date}`,
    );
    expect(marketplace["lapse.claimTimeout.label"]).toBe(
      EDITOR_REQUEST_STATE_META.CLAIM_TIMEOUT.label,
    );
    expect(marketplace["lapse.deliveryTimeout.label"]).toBe(
      EDITOR_REQUEST_STATE_META.DELIVERY_TIMEOUT.label,
    );
    expect(marketplace["lapse.fallback.label"]).toBe(
      EDITOR_REQUEST_STATE_META.CANCELLED.label,
    );
  });

  it("the OTHER lane's badge says the same words, in the catalogue that now owns them", () => {
    // `lib/editing/jobs-list.ts` reads this key back out of the catalogue for
    // its `EDITOR_STATE_LABEL.EDITOR_WORKING`, so pinning the key here pins the
    // whole lane. Two lanes, one sentence for "this job is yours and open" —
    // and the allowlist entry that lets the catalogue hold the literal is only
    // honest while this assertion stands.
    expect(jobs["list.badge.editorWorking"]).toBe(
      EDITOR_REQUEST_STATE_META.CLAIMED.label,
    );
  });
});
