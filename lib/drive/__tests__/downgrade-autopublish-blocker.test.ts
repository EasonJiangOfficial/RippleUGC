/**
 * WHY the managed-creator drive hole is a BLOCKER, not a nit.
 *
 * This documents (cheaply, at the gate seam — NOT by driving the full worker)
 * the second half of the incident: once a creator LEAVES the managed roster the
 * gate flips false, so the worker's hold `if (isManaged) { … importUltraReadyFile
 * (…, "PENDING_APPROVAL") }` (worker/index.ts) no longer runs.
 *
 * ⚠️ Spec Q17 deleted the ULTRA tier, so the trigger is now ROSTER REMOVAL
 * rather than a plan downgrade — but the hazard is byte-for-byte the same, and
 * that is exactly why this file was rewritten instead of deleted. The
 * remediation (`demoteUltraDriveFolders`) moved with it: it now runs inside the
 * VA-assignment DELETE transaction, the moment the hold actually releases. Imported rows fall to
 * the legacy path whose status is:
 *
 *     const status = postNeedsApproval(folder.campaign) ? "PENDING_APPROVAL" : "SCHEDULED";
 *
 * For a NON-brand-sponsored campaign postNeedsApproval is false, so the row is
 * created SCHEDULED — i.e. it AUTO-PUBLISHES. Combined with a folderId that may
 * still point at the RAW inbox, that is unedited footage published to the
 * creator's real Instagram/TikTok. The fix pauses the import (fail-closed)
 * before this status is ever reached.
 *
 * NOTE: this asserts the gate + the status expression, not an end-to-end worker
 * run (logged as a CONCERN).
 */
import { describe, it, expect } from "vitest";
import { postNeedsApproval } from "@/lib/approval/gate";
import { isVaManagedDriveOwner } from "@/lib/drive/va-working-hours";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
/** The worker's exact status derivation for an UNMANAGED import row. */
function workerImportStatus(campaign: Parameters<typeof postNeedsApproval>[0]): string {
  return postNeedsApproval(campaign) ? "PENDING_APPROVAL" : "SCHEDULED";
}

describe("post-de-rostering auto-publish consequence (BLOCKER rationale)", () => {
  it("a de-rostered creator is no longer managed, so the PENDING_APPROVAL hold is skipped", () => {
    // The VaAssignment row is gone — whatever the plan says.
    expect(isVaManagedDriveOwner({ managedByVa: null })).toBe(false);
    // Positive control, so the assertions above can actually fail on a mutation.
    expect(isVaManagedDriveOwner({ managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS })).toBe(true);
  });

  it("a non-brand campaign import is created SCHEDULED (auto-publishes), not held", () => {
    // Own campaign (brandId null) — the common case for a downgraded creator.
    expect(
      workerImportStatus({
        brandId: null,
        brand: null,
        requireApproval: true,
        approvalMode: "DISCORD",
      }),
    ).toBe("SCHEDULED");
  });

  it("only a brand-sponsored, force-approval campaign would be held — not the norm", () => {
    expect(
      workerImportStatus({
        brandId: "brand-1",
        brand: { orgType: "BRAND" },
        requireApproval: true,
        approvalMode: "ON_SITE",
      }),
    ).toBe("PENDING_APPROVAL");
  });
});
