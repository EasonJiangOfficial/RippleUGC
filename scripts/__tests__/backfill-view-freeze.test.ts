/**
 * The one decision scripts/backfill-view-freeze.ts makes: is this post past
 * ITS OWN counting window?
 *
 * The owner authorised the retroactive freeze with one condition — "except for
 * the overide keep the overides". A blanket 14 would freeze 66 production
 * posts belonging to campaigns that deliberately WIDENED their window (one at
 * 36, two at 60) and are still inside it. These cases pin that it cannot.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { freezeDecision } from "../backfill-view-freeze";
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";

const NOW = new Date("2026-08-24T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;
/** A post published `days` before NOW. */
const postedDaysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS);

describe("the per-campaign override is honoured, not flattened to the site value", () => {
  it("a campaign at 60 does NOT freeze a day-30 post the site's 14 would have", () => {
    const d = freezeDecision(postedDaysAgo(30), 60, 14, NOW);
    expect(d.window).toBe(60);
    expect(d.freeze).toBe(false);
  });

  it("the same campaign DOES freeze once the post is past day 60", () => {
    expect(freezeDecision(postedDaysAgo(70), 60, 14, NOW).freeze).toBe(true);
  });

  it("a campaign at 36 does not freeze at day 20, but does at day 40", () => {
    expect(freezeDecision(postedDaysAgo(20), 36, 14, NOW).freeze).toBe(false);
    expect(freezeDecision(postedDaysAgo(40), 36, 14, NOW).freeze).toBe(true);
  });

  it("a NULL override inherits the site value and freezes there", () => {
    const d = freezeDecision(postedDaysAgo(20), null, 14, NOW);
    expect(d.window).toBe(14);
    expect(d.freeze).toBe(true);
  });

  it("a campaign NARROWER than the site freezes earlier — the override wins BOTH ways", () => {
    const d = freezeDecision(postedDaysAgo(10), 7, 30, NOW);
    expect(d.window).toBe(7);
    expect(d.freeze).toBe(true);
  });

  it("with no site value the chain ends at the shared default, never a local one", () => {
    const d = freezeDecision(postedDaysAgo(20), null, null, NOW);
    expect(d.window).toBe(DEFAULT_VIEW_FREEZE_DAYS);
    expect(d.freeze).toBe(true);
  });
});

describe("the boundary matches the sync path to the day", () => {
  it("is strictly greater-than: a post exactly at day 14 is NOT frozen", () => {
    // lib/sync/instagram-sync.ts uses `differenceInDays(...) > window`, so day
    // 14 still counts and day 15 does not. A `>=` here would freeze a day the
    // live sync still pays for.
    expect(freezeDecision(postedDaysAgo(14), null, 14, NOW).freeze).toBe(false);
    expect(freezeDecision(postedDaysAgo(15), null, 14, NOW).freeze).toBe(true);
  });

  it("truncates a partial day rather than rounding it up", () => {
    const justOver14 = new Date(NOW.getTime() - (14 * DAY_MS + 6 * 3600_000));
    const d = freezeDecision(justOver14, null, 14, NOW);
    expect(d.age).toBe(14);
    expect(d.freeze).toBe(false);
  });

  it("a brand-new post is never frozen", () => {
    expect(freezeDecision(postedDaysAgo(0), null, 14, NOW).freeze).toBe(false);
  });
});

describe("this is the ONLY view-freeze backfill (no divergent duplicate)", () => {
  it("scripts/backfill-pfm-view-freeze.ts stays deleted", () => {
    // PR #1513 shipped a second, PFM-only backfill for the SAME `viewsFrozen`
    // column with a DIFFERENT boundary: a raw millisecond `>` instead of the
    // truncating day comparison pinned above. Measured on production
    // 2026-08-25 over the 21,059 unfrozen, view-synced PlatformPost rows (all
    // 21,059 of which are POST_FOR_ME, so the PFM narrowing bought nothing):
    // the millisecond form freezes 16,099 rows, the truncating form 15,788 —
    // 311 rows on which the two backfills disagree, every one of them only
    // fractionally past its window and still counted by the live sync.
    //
    // Its header also told the operator that `--apply` "stops pay-counting".
    // It does not: lib/pay-cycle-service.ts pays on `viewCount` and never
    // reads `viewsFrozen`. The freeze is indirect — the sync stops updating
    // `viewCount` past the window — so flipping the flag on already-synced
    // posts changes no money at all. The surviving script says so explicitly.
    //
    // Two scripts for one write-only column is one too many. If a second one
    // is ever needed, it must reuse `freezeDecision` rather than re-derive the
    // boundary.
    expect(
      existsSync(join(process.cwd(), "scripts", "backfill-pfm-view-freeze.ts")),
    ).toBe(false);
  });
});
