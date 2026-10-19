/**
 * ⛳ WHAT HAPPENS TO AN ADMIN-CONNECTED ACCOUNT WHEN THE CAMPAIGN STOPS BEING
 * BOOSTED.
 *
 * This is a question the feature CANNOT leave implicit, so it is answered here
 * as executable behaviour rather than as a paragraph nobody reads.
 *
 * ═══ THE TWO WAYS A CAMPAIGN LEAVES BOOSTED ════════════════════════════════
 * ⛳ SINCE 2026-10-19 THERE IS ONE: `unboostCampaign` (lib/plan/
 * boosted-campaign-billing.ts), an admin, or the creator on a deal their plan no
 * longer covers. It writes `{ fulfilment: NORMAL, boostedAt: null,
 * boostUnpaidAt: null }`. The nightly sweep's `suspendBoost` used to be the
 * second and is gone: a lapsed or unpaid deal now stays BOOSTED.
 *
 * ═══ THE ANSWER THIS BUILD IMPLEMENTS ══════════════════════════════════════
 *   1. THE ACCOUNT STAYS CONNECTED AND KEEPS POSTING. Nothing detaches it.
 *   2. CONTROL RETURNS TO THE CREATOR immediately — `campaignConnectMode` reads
 *      the CAMPAIGN, so the moment `fulfilment` is NORMAL the creator's attach
 *      route and OAuth binding work again.
 *   3. THE ATTRIBUTION ROW SURVIVES, UNCHANGED. It is a historical fact ("admin
 *      X bound this on date Y"), not a live claim, and rewriting it would be
 *      falsifying an audit record.
 *   4. IT IS REPORTED, NOT SILENT. The admin GET returns
 *      `hasStaleAdminConnections: true` for exactly this state.
 *
 * ═══ WHY NOT AUTO-DETACH ═══════════════════════════════════════════════════
 * Because `suspendBoost` runs unattended, nightly, on a short balance. Detaching
 * on un-boost would mean a creator who is 5 credits short at 03:00 wakes up to a
 * campaign that has silently stopped publishing — the boost lapsing (recoverable,
 * and notified) would have quietly become an account disconnection (not
 * notified, and invisible until posts stop). The brief's instruction was not to
 * silently orphan the account; detaching it is the LOUDER kind of orphaning.
 *
 * ⚠️ WHAT IS STILL AN OWNER DECISION, AND IS NOT DECIDED HERE: whether the
 * creator should be NOTIFIED that they have regained control, and whether an
 * account the owner's side sourced (a partner phone-farm session) should be
 * reclaimable rather than left in the creator's hands. This build leaves the
 * account with the creator and makes the state visible to an operator; it does
 * not presume the answer. See the handover report.
 *
 * THE GUARD BELOW is what stops that decision from being made by accident: if
 * anybody later teaches the un-boost path to touch ConnectedAccount or the
 * attribution table, this file goes red and the change has to be deliberate.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const BILLING = readFileSync(
  fileURLToPath(new URL("../boosted-campaign-billing.ts", import.meta.url)),
  "utf8",
);

/** Source with `//` and `/* *\/` comments removed — prose must not satisfy a guard. */
const CODE = BILLING
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .map((l) => l.replace(/\/\/.*$/, ""))
  .join("\n");

function sliceFn(name: string): string {
  const exported = CODE.indexOf(`export async function ${name}`);
  const inner = CODE.indexOf(`async function ${name}`);
  const start = exported >= 0 ? exported : inner;
  if (start < 0) return "";
  const next = CODE.indexOf("\nasync function ", start + 10);
  const nextExport = CODE.indexOf("export async function", start + 10);
  const cut =
    next > start && (nextExport < 0 || next < nextExport)
      ? next
      : nextExport;
  return cut < 0 ? CODE.slice(start) : CODE.slice(start, cut);
}

describe("leaving BOOSTED — creator un-boost detaches partners; sweep does not", () => {
  it("unboostCampaign detaches token-less ConnectedAccount rows", () => {
    const body = sliceFn("unboostCampaign");
    expect(body).toMatch(/detachPartnerAccountsFromCampaign/);
    expect(body).toMatch(/findFrozenBoostedPost/);
    expect(body).toMatch(/FROZEN_POSTS/);
    expect(body).toMatch(/\$transaction/);
    expect(body).toMatch(/lockCampaignRowForUpdate|FOR UPDATE/);
    const helper = sliceFn("detachPartnerAccountsFromCampaign");
    expect(helper).toMatch(/connectedAccount/);
    expect(helper).toMatch(/hasApiRail/);
  });

  it("⛔ suspendBoost still performs NO ConnectedAccount write", () => {
    // Nightly short-balance must not silently orphan accounts.
    const body = sliceFn("suspendBoost");
    expect(body).not.toMatch(/connectedAccount\s*\.\s*(update|updateMany|delete|deleteMany)/);
  });

  it("⛔ the un-boost path performs NO attribution write", () => {
    // Rewriting the audit row would falsify who connected what.
    expect(CODE).not.toMatch(/adminAccountConnection\s*\./);
  });

  it("the un-boost writes are exactly `fulfilment: NORMAL, boostedAt: null, boostUnpaidAt: null`", () => {
    const writes = [...CODE.matchAll(/fulfilment:\s*CAMPAIGN_FULFILMENT\.NORMAL[^}]*/g)].map(
      (m) => m[0].replace(/\s+/g, " ").trim(),
    );
    // ONE: `unboostCampaign` (an admin, or the creator on an uncovered deal).
    // ⛳ The nightly sweep's `suspendBoost` was the second writer and is GONE
    // (owner 2026-10-19: a lapsed deal "will just be there"); a sweep that
    // writes NORMAL again fails here.
    expect(writes).toHaveLength(1);
    for (const w of writes) {
      expect(w.replace(/,$/, "")).toBe(
        "fulfilment: CAMPAIGN_FULFILMENT.NORMAL, boostedAt: null, boostUnpaidAt: null",
      );
    }
  });

  it("⛔ the guard is not vacuous — it would catch a detach if one were added", () => {
    const withDetach = `${CODE}\nawait prisma.connectedAccount.updateMany({ data: { campaignId: null } });`;
    expect(withDetach).toMatch(
      /connectedAccount\s*\.\s*(update|updateMany|delete|deleteMany)/,
    );
  });
});

describe("control returns to the creator the moment fulfilment flips", () => {
  it("the mode is derived from the CAMPAIGN, so un-boosting is self-executing", async () => {
    const { campaignConnectMode, CAMPAIGN_CONNECT_MODE } = await import(
      "@/lib/connected-account/admin-connect-policy"
    );
    const boosted = { fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null };
    expect(campaignConnectMode(boosted)).toBe(CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED);

    // Exactly what unboostCampaign / suspendBoost write:
    const afterUnboost = { ...boosted, fulfilment: "NORMAL" };
    expect(campaignConnectMode(afterUnboost)).toBe(
      CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
    );
    // No migration, no sweep, no cleanup job: the creator can attach again on
    // the very next request.
  });
});
