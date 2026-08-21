/**
 * The repair script's decision rule — the whole safety surface of a script
 * that writes to production. Pure, so no database is involved.
 *
 * The rule must be CONSERVATIVE in one direction only: it may decline to
 * repair a row it cannot prove, but it must never re-attach a row to a
 * campaign that was not its own. A wrong `campaignId` would move a creator's
 * published history — and therefore their pay — onto another brand's cycle.
 */
import { describe, it, expect } from "vitest";
import {
  decideRepair,
  type LiveRow,
  type RetiredRow,
} from "@/scripts/repair-retired-account-campaign-links";

const RETIRED: RetiredRow = {
  id: "old-pfm",
  userId: "user-1",
  platform: "INSTAGRAM",
  username: "writingwitheason",
  provider: "POST_FOR_ME",
  platformUserId: "17841426004801",
  campaignId: null,
  disconnectedAt: new Date("2026-08-20T22:30:36.572Z"),
};

const SURVIVOR: LiveRow = {
  id: "new-outstand",
  userId: "user-1",
  platform: "INSTAGRAM",
  username: "writingwitheason",
  provider: "OUTSTAND",
  campaignId: "camp-1",
};

describe("decideRepair", () => {
  it("restores the survivor's campaign onto the row the reconnect retired", () => {
    const d = decideRepair(RETIRED, [SURVIVOR]);
    expect(d.kind).toBe("repair");
    expect(d.kind === "repair" && d.campaignId).toBe("camp-1");
    expect(d.kind === "repair" && d.survivor.id).toBe("new-outstand");
  });

  it("matches the handle case-insensitively and ignores a leading @", () => {
    const d = decideRepair(
      { ...RETIRED, username: "@WritingWithEason" },
      [{ ...SURVIVOR, username: "writingwitheason " }],
    );
    expect(d.kind).toBe("repair");
  });

  it("NEVER matches two rows from the same provider — they are different accounts", () => {
    // The safety rail. Within one provider `platformUserId` is comparable, so
    // a difference really does mean a different social account.
    const d = decideRepair(RETIRED, [{ ...SURVIVOR, provider: "POST_FOR_ME" }]);
    expect(d).toMatchObject({ kind: "skip", reason: "no live cross-provider survivor" });
  });

  it("leaves a creator REMOVED from the org alone (no survivor exists)", () => {
    // lib/remove-creator.ts nulls campaignId deliberately. Such a row has no
    // live cross-provider twin, so the rule declines it — the exact behaviour
    // that stops this script from undoing an intentional detach.
    expect(decideRepair(RETIRED, [])).toMatchObject({
      kind: "skip",
      reason: "no live cross-provider survivor",
    });
  });

  it("refuses to guess when two live rows share the handle", () => {
    const d = decideRepair(RETIRED, [
      SURVIVOR,
      { ...SURVIVOR, id: "other", provider: "META_DIRECT", campaignId: "camp-2" },
    ]);
    expect(d.kind).toBe("skip");
    expect(d.kind === "skip" && d.reason).toMatch(/ambiguous/);
  });

  it("declines when the survivor holds no campaign — nothing to restore", () => {
    expect(decideRepair(RETIRED, [{ ...SURVIVOR, campaignId: null }])).toMatchObject({
      kind: "skip",
      reason: "survivor holds no campaign link",
    });
  });

  it("declines a handle that is really the provider's own id", () => {
    // The OAuth callback falls back to `username || platformUserId`.
    const row = { ...RETIRED, username: "17841426004801" };
    expect(decideRepair(row, [{ ...SURVIVOR, username: "17841426004801" }])).toMatchObject({
      kind: "skip",
      reason: "handle is really the provider id",
    });
  });

  it("declines an empty handle", () => {
    expect(decideRepair({ ...RETIRED, username: "" }, [SURVIVOR])).toMatchObject({
      kind: "skip",
      reason: "no usable handle",
    });
  });

  it("never touches a row that already has a link", () => {
    expect(decideRepair({ ...RETIRED, campaignId: "camp-9" }, [SURVIVOR])).toMatchObject({
      kind: "skip",
      reason: "already has a campaign link",
    });
  });

  it("never crosses users or platforms", () => {
    expect(decideRepair(RETIRED, [{ ...SURVIVOR, userId: "user-2" }])).toMatchObject({
      kind: "skip",
    });
    expect(decideRepair(RETIRED, [{ ...SURVIVOR, platform: "TIKTOK" }])).toMatchObject({
      kind: "skip",
    });
  });
});
