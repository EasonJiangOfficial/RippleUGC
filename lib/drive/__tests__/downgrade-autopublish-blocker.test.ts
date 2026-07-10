/**
 * WHY the ULTRA-downgrade drive hole is a BLOCKER, not a nit.
 *
 * This documents (cheaply, at the gate seam — NOT by driving the full worker)
 * the second half of the incident: once a creator is downgraded, isUltra flips
 * false, so the worker's ULTRA hold `if (isUltra) { … importUltraReadyFile(…,
 * "PENDING_APPROVAL") }` (worker/index.ts) no longer runs. Imported rows fall to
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
import { isUltraCreator } from "@/lib/drive/va-working-hours";

/** The worker's exact status derivation for a non-ULTRA import row. */
function workerImportStatus(campaign: Parameters<typeof postNeedsApproval>[0]): string {
  return postNeedsApproval(campaign) ? "PENDING_APPROVAL" : "SCHEDULED";
}

describe("post-downgrade auto-publish consequence (BLOCKER rationale)", () => {
  it("a downgraded creator is no longer ULTRA, so the ULTRA PENDING_APPROVAL hold is skipped", () => {
    expect(isUltraCreator("PRO")).toBe(false);
    expect(isUltraCreator("FREE")).toBe(false);
    expect(isUltraCreator("MAX")).toBe(false);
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
