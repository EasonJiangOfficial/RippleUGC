/**
 * ⛳⛳ THE BOOSTED LABEL READS `fulfilment` AND NOTHING ELSE.
 *
 * ═══ THIS FILE IS `boosted-pending-display-wiring.test.ts`, INVERTED ═══════
 * Renamed rather than deleted, so the reversal reads as a diff.
 *
 * WAS (2026-08-27): a pending boost must REACH the surfaces that draw the
 * mark, so every one of them had to be handed `Campaign.boostRequestedAt` and
 * a surface that forgot to forward it was a silent no-op.
 *
 * NOW (owner, 2026-08-31, verbatim): *"voice cursor is a boosted campaign what
 * do you mean pending"*, *"what is pending boost"*, *"that shoudlnt be a
 * thing"*, *"boosted status doesnt depend on social media account connection
 * if thats the issue"*, *"and it doesnt depend on jumping on a call"*.
 *
 * The defect that ruling names is exactly what the old guard PROTECTED: the
 * UGC Deal page rendered "FULFILMENT: Boosted" with a BOOSTED badge for a deal
 * whose `fulfilment` was NORMAL. A screen must not assert a fact the database
 * contradicts, so the wiring this file used to demand is now forbidden.
 *
 * ⛳ THE HALF THAT SURVIVES UNCHANGED, and the reason a source guard is still
 * the right shape: ONE predicate, `isPartnerRailCampaign`
 * (lib/plan/boosted-campaigns.ts), read by every surface that draws the mark.
 * Five surfaces once re-spelled the question locally and drifted. A render
 * test cannot see a surface re-spelling it; this reads the source.
 *
 * ⚠️ IF YOU ARE HERE BECAUSE THIS IS RED: do not add `boostRequestedAt` back
 * to a display path, and do not re-spell `fulfilment === "BOOSTED"` inline.
 * Read the predicate.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

/** Surfaces that DRAW the mark and must therefore call the shared predicate. */
const PREDICATE_READERS: ReadonlyArray<readonly [string, string]> = [
  ["components/posts/composer/NewVideoComposer.tsx", "the composer deal picker"],
  ["components/posts/PostPlannerTable.tsx", "the planner rows"],
  ["components/posts/PlannerSlideout.tsx", "the planner slideout"],
];

/**
 * SPEC CHANGE 2026-10-21 (owner: "boosted campaigns no longer exist"). These
 * surfaces no longer draw a boosted mark at all, so they must not read the
 * predicate — or re-spell it inline — to bring one back.
 */
const MARK_RETIRED: ReadonlyArray<readonly [string, string]> = [
  ["components/campaigns/CampaignsPageContent.tsx", "the live UGC deals grid"],
  ["components/campaigns/CampaignCard.tsx", "the standalone deal card"],
  ["components/posts/composer/DealOptionRow.tsx", "the shared deal row, both flows"],
  ["app/campaigns/[id]/page.tsx", "the deal detail page"],
];

/**
 * Every surface above, plus the pages that BUILD their payloads. A display
 * path that reads or forwards the retired column is the false-label defect
 * coming back.
 */
const MUST_NOT_READ_PENDING: ReadonlyArray<string> = [
  ...PREDICATE_READERS.map(([file]) => file),
  ...MARK_RETIRED.map(([file]) => file),
  "app/posts/create/page.tsx",
  "components/campaigns/BoostCampaignPanel.tsx",
];

describe("one predicate draws the mark, everywhere", () => {
  it.each(PREDICATE_READERS)(
    "%s reads isPartnerRailCampaign (%s)",
    (file) => {
      expect(read(file)).toContain("isPartnerRailCampaign");
    },
  );

  it.each(MARK_RETIRED)(
    "%s draws no boosted mark any more (%s)",
    (file) => {
      const src = read(file);
      expect(src).not.toContain("isPartnerRailCampaign");
      expect(src).not.toMatch(/fulfilment\s*===\s*["']BOOSTED["']/);
    },
  );

  it("the predicate itself reads fulfilment and nothing else", () => {
    // ⛳ THE ROOT CAUSE, PINNED AT ITS SOURCE. Every surface above is only as
    // truthful as this one function. A second input here re-breaks all seven
    // at once, which is precisely what happened on 2026-08-27.
    const src = read("lib/plan/boosted-campaigns.ts");
    const body = src.slice(src.indexOf("export function isPartnerRailCampaign"));
    // `\n}\n` and not `\n}` — the parameter's inline object type closes with
    // `\n})`, which would cut the slice before the return statement.
    const fn = body.slice(0, body.indexOf("\n}\n"));
    expect(fn).toContain("CAMPAIGN_FULFILMENT.BOOSTED");
    expect(fn).not.toContain("boostRequestedAt");
  });
});

describe("⛔ no display path reads the retired pending column", () => {
  it.each(MUST_NOT_READ_PENDING)("%s does not read boostRequestedAt", (file) => {
    // Comments may still NAME it — the supersession notes are the point of
    // this repo's convention. Only real reads are forbidden, so strip
    // comment lines before looking.
    const code = read(file)
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    expect(code).not.toContain("boostRequestedAt");
  });

  it("the schema KEEPS the column, even though nothing reads it", () => {
    // ⛔ STOP READING IT, KEEP THE DATA. Dropping the column in the same
    // change as the behaviour is how this becomes unrecoverable, and the rows
    // in it are real creators' real intent. See its schema doc.
    expect(read("prisma/schema.prisma")).toContain("boostRequestedAt DateTime?");
  });
});
