import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isInertSwelloMutation } from "../boosted-metrics-origin";
import { canonicalSwelloRequest } from "../operation-journal";

// The gate the PlatformPost linker and the boosted metrics origin share. A
// settled edit of a posted schedule used to block its views link forever
// (3 of 3 edited posts unlinked on production, 2026-10-17).
const hash = (body: unknown) => createHash("sha256").update(canonicalSwelloRequest(body)).digest("hex");
const patch = (state: string, scheduleOperationId = "s1", over: Record<string, unknown> = {}) => {
  const requestBody = { scheduleOperationId, patch: { scheduled_for: "2026-10-20T16:00:00Z" } };
  return { action: "PATCH", state, requestBody, requestHash: hash(requestBody), ...over } as never;
};
const cancel = (state: string) => ({ action: "CANCEL", state, requestBody: { scheduleOperationId: "s1" }, requestHash: "x" }) as never;

describe("isInertSwelloMutation", () => {
  it.each(["RECEIPT_CONFIRMED", "REFUSED"])("a settled %s edit of this schedule does not block", state => {
    expect(isInertSwelloMutation(patch(state), "s1")).toBe(true);
  });
  it("a SUPERSEDED edit (REFUSED with that code) does not block", () => {
    expect(isInertSwelloMutation(patch("REFUSED", "s1", { refusalCode: "SUPERSEDED" }), "s1")).toBe(true);
  });
  it.each(["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE"])("a %s edit parked for a resend blocks: Swello may still apply it", refusalCode => {
    expect(isInertSwelloMutation(patch("REFUSED", "s1", { refusalCode, leaseExpiresAt: new Date() }), "s1")).toBe(false);
    // Once the resend pass settles it (lease cleared), it no longer blocks.
    expect(isInertSwelloMutation(patch("REFUSED", "s1", { refusalCode, leaseExpiresAt: null }), "s1")).toBe(true);
  });
  it.each(["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"])("an unsettled %s edit blocks", state => {
    expect(isInertSwelloMutation(patch(state), "s1")).toBe(false);
  });
  it("an edit of another schedule, or naming none, blocks", () => {
    expect(isInertSwelloMutation(patch("RECEIPT_CONFIRMED", "s2"), "s1")).toBe(false);
    const requestBody = { patch: { caption: "x" } };
    expect(isInertSwelloMutation({ action: "PATCH", state: "RECEIPT_CONFIRMED", requestBody, requestHash: hash(requestBody) } as never, "s1")).toBe(false);
  });
  it("an edit whose body no longer matches its hash blocks", () => {
    expect(isInertSwelloMutation(patch("RECEIPT_CONFIRMED", "s1", { requestHash: "tampered" }), "s1")).toBe(false);
    expect(isInertSwelloMutation(patch("RECEIPT_CONFIRMED", "s1", { requestBody: { scheduleOperationId: "s1", patch: { caption: "changed" } } }), "s1")).toBe(false);
  });
  it("CANCEL rules are unchanged: only LOCKED and UNCHANGED pass, tied or not", () => {
    for (const state of ["CANCEL_LOCKED", "CANCEL_UNCHANGED"]) expect(isInertSwelloMutation(cancel(state), "other")).toBe(true);
    for (const state of ["INTENT", "CANCEL_ATTEMPTING", "CANCEL_UNKNOWN", "CANCEL_OBSERVED", "CANCEL_CONFIRMED"]) expect(isInertSwelloMutation(cancel(state), "s1")).toBe(false);
  });
});
