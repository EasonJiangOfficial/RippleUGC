import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { evaluateSwelloEditReadback, isSettledSwelloEdit, validateSwelloEdit } from "../remote-edit";
import { BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";

const intent = { remotePostId: "post-1", remoteContentId: 11, remoteAccountId: 22, platform: "instagram", patch: { caption: "new", scheduled_for: "2026-09-15T18:00:00Z" }, priorScheduledTimes: ["2026-09-15T18:10:00Z"] };
const row = { id: "post-1", content_id: 11, account_id: 22, platform: "instagram", status: "queued", caption: "new", scheduled_for: "2026-09-15T18:20:00Z" };
it("uses the same three-hour minimum for a new boosted edit time", () => {
  const now = new Date("2026-09-13T12:00:00Z");
  expect(() => validateSwelloEdit({ scheduled_for: "2026-09-13T14:59:59Z" }, now)).toThrow("INVALID_SCHEDULE");
  expect(validateSwelloEdit({ scheduled_for: "2026-09-13T15:00:00Z" }, now)).toEqual({ scheduled_for: "2026-09-13T15:00:00Z" });
  // Past the door (a later account's claim, a parked resend): the 5-minute pipeline grace.
  expect(validateSwelloEdit({ scheduled_for: "2026-09-13T14:55:00Z" }, now, BOOSTED_PIPELINE_MIN_LEAD_MS)).toEqual({ scheduled_for: "2026-09-13T14:55:00Z" });
  expect(() => validateSwelloEdit({ scheduled_for: "2026-09-13T14:54:59Z" }, now, BOOSTED_PIPELINE_MIN_LEAD_MS)).toThrow("INVALID_SCHEDULE");
});
describe("Swello remote edit proof", () => {
  it("requires exact post, content, account and platform identity", () => {
    for (const bad of [{ id: "other" }, { content_id: 12 }, { account_id: 23 }, { platform: "tiktok" }]) expect(evaluateSwelloEditReadback(intent, { ...row, ...bad })).toBe("PENDING");
  });
  it("never treats an old cached time within the new jitter window as proof", () => {
    expect(evaluateSwelloEditReadback(intent, { ...row, scheduled_for: intent.priorScheduledTimes[0] })).toBe("PENDING");
  });
  it("a jittered time across midnight ET is proof (23:30 EDT read back as 00:15)", () => {
    const late = { ...intent, patch: { caption: "new", scheduled_for: "2026-09-16T03:30:00Z" } };
    expect(evaluateSwelloEditReadback(late, { ...row, scheduled_for: "2026-09-16T04:15:00Z" })).toBe("CONFIRMED");
  });
  it("a fresh read (2xx answered, past Swello's feed cache) proves even a time or caption Swello held before", () => {
    expect(evaluateSwelloEditReadback(intent, { ...row, scheduled_for: intent.priorScheduledTimes[0] }, true)).toBe("CONFIRMED");
    const captionBack = { ...intent, patch: { caption: "old" }, priorCaptions: ["old", "new"] };
    expect(evaluateSwelloEditReadback(captionBack, { ...row, caption: "old" })).toBe("PENDING");
    expect(evaluateSwelloEditReadback(captionBack, { ...row, caption: "old" }, true)).toBe("CONFIRMED");
    // Fresh never excuses a wrong value.
    expect(evaluateSwelloEditReadback(intent, { ...row, scheduled_for: "2026-09-15T22:00:00Z" }, true)).toBe("PENDING");
  });
  it("requires both changed fields and accepts a new exact-ID observed time", () => {
    expect(evaluateSwelloEditReadback(intent, row)).toBe("CONFIRMED");
    expect(evaluateSwelloEditReadback(intent, { ...row, caption: "old" })).toBe("PENDING");
    expect(evaluateSwelloEditReadback(intent, { ...row, scheduled_for: "2026-09-15T22:00:00Z" })).toBe("PENDING");
  });
  it("does not downgrade terminal or publishing receipts into edit success", () => {
    for (const status of ["posted", "cancelled", "failed", "in progress"]) expect(evaluateSwelloEditReadback(intent, { ...row, status })).toBe("TERMINAL");
  });
  it("only settled PATCH permits conflicting work", () => {
    for (const state of ["INTENT", "ATTEMPTING", "UNKNOWN", "RECEIPT_PENDING"]) expect(isSettledSwelloEdit({ action: "PATCH", state })).toBe(false);
    for (const state of ["REFUSED", "RECEIPT_CONFIRMED"]) expect(isSettledSwelloEdit({ action: "PATCH", state })).toBe(true);
  });
  it("rejects unsupported edits, lock/lead violations and accepts caption-only", () => {
    const now = new Date("2026-09-10T12:00:00Z");
    expect(() => validateSwelloEdit({ sound_url: "https://example.com" }, now)).toThrow();
    expect(() => validateSwelloEdit({ scheduled_for: "2026-09-10T13:00:00Z" }, now)).toThrow();
    expect(validateSwelloEdit({ caption: "" }, now)).toEqual({ caption: "" });
  });
});
