/**
 * ⛳ EXACTLY ONE CODE PATH MAY EVER SET `Campaign.fulfilment` TO `BOOSTED`.
 *
 * The brief for the campaign-page boost toggle is explicit: everything must
 * route through `POST /api/campaigns/[id]/boost`, which is a thin HTTP skin
 * over `boostCampaign` (lib/plan/boosted-campaign-billing.ts). A SECOND write
 * site is a billing defect by construction — it is a way to grant the
 * partner rail's $25/month cost without going through the charge, the
 * per-creator advisory lock, or the entitlement check `boostCampaign` all
 * live behind.
 *
 * This scans the real source tree (not a hand-picked file list, which a new
 * write site could simply not be added to) for the literal write shape and
 * asserts it exists in exactly one place. `boosted-campaigns.ts` itself is
 * exempt: it only DECLARES the `CAMPAIGN_FULFILMENT.BOOSTED` constant and
 * documents the rule — it contains no `fulfilment:` write of its own.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { stripComments } from "@/__tests__/design/strip-comments";

const ROOT = join(__dirname, "..", "..", "..");
const SCAN_DIRS = ["app", "lib", "components"];
const SKIP_DIR_NAMES = new Set(["node_modules", ".next", "__tests__", ".git"]);

/**
 * The literal WRITE shape, not the READ predicate. Both look like
 * `fulfilment: CAMPAIGN_FULFILMENT.BOOSTED` in isolation — that exact text
 * is also `BOOSTED_CAMPAIGN_WHERE`'s `where:` fragment
 * (lib/plan/boosted-campaigns.ts), which reads BOOSTED rows and writes
 * nothing. What distinguishes an actual write is `boostedAt` set in the
 * SAME statement — a documented invariant of its own ("`boostedAt` is
 * written in the SAME statement as `fulfilment`", boostCampaign's
 * docblock) — so requiring it here is not a loosened guard, it is reading
 * the same invariant the driver already promises. Comments are stripped
 * first so prose discussing the rule (like this file's own header) can
 * never satisfy or trip it.
 */
const WRITE_PATTERN =
  /fulfilment\s*:\s*(CAMPAIGN_FULFILMENT\.BOOSTED|["']BOOSTED["'])\s*,\s*boostedAt\s*:/;

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIR_NAMES.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
}

// SPEC CHANGE (owner 2026-10-21, verbatim): "prevent peopel from using boosted
// or making boosted campaigns". `boostCampaign` was the one writer; it now
// refuses with RETIRED before any write, so the count of write sites is ZERO.
describe("⛔ no write site sets a campaign BOOSTED any more", () => {
  it("nothing writes `fulfilment: ...BOOSTED` (boostCampaign was the last)", () => {
    const files: string[] = [];
    for (const dir of SCAN_DIRS) walk(join(ROOT, dir), files);

    const hits = files
      .filter((f) => WRITE_PATTERN.test(stripComments(readFileSync(f, "utf8"))))
      .map((f) => relative(ROOT, f).split("\\").join("/"));

    expect(hits).toEqual([]);
  });
});
