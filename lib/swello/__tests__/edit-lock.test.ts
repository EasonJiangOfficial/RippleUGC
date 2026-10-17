import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SWELLO_EDITABLE_REMOTE_STATUSES, SWELLO_EDIT_LOCK_MS, swelloEditLocked } from "@/lib/swello/edit-lock";
import { canRescheduleInline } from "@/lib/planner/inline-reschedule";

const NOW = Date.parse("2026-10-17T03:00:00Z");
const away = (ms: number) => new Date(NOW + ms).toISOString();

describe("swelloEditLocked (Swello's 2h edit lock, as remote-edit.ts compares)", () => {
  it("is locked at exactly 2h and inside it, open one ms past it", () => {
    expect(swelloEditLocked([away(SWELLO_EDIT_LOCK_MS)], NOW)).toBe(true);
    expect(swelloEditLocked([away(SWELLO_EDIT_LOCK_MS - 1)], NOW)).toBe(true);
    expect(swelloEditLocked([away(SWELLO_EDIT_LOCK_MS + 1)], NOW)).toBe(false);
  });
  it("is locked when ANY account is inside the lock (the server refuses the whole edit)", () => {
    expect(swelloEditLocked([away(5 * SWELLO_EDIT_LOCK_MS), away(SWELLO_EDIT_LOCK_MS - 60_000)], NOW)).toBe(true);
  });
  it("ignores missing and unparseable times", () => {
    expect(swelloEditLocked([null, undefined, "nope"], NOW)).toBe(false);
  });
  it("equals LOCK_MS in lib/swello/remote-edit.ts (the server's rule)", () => {
    const source = readFileSync(join(process.cwd(), "lib/swello/remote-edit.ts"), "utf8");
    const match = source.match(/const LOCK_MS = ([\d\s*_]+);/);
    expect(match).toBeTruthy();
    expect(Function(`return ${match![1]}`)()).toBe(SWELLO_EDIT_LOCK_MS);
    expect(source).toMatch(/- Date\.now\(\) <= LOCK_MS\) return refuse\("LOCKED"\)/);
  });
  it("its editable Swello statuses equal LIVE_REMOTE in remote-edit.ts", () => {
    const source = readFileSync(join(process.cwd(), "lib/swello/remote-edit.ts"), "utf8");
    const match = source.match(/const LIVE_REMOTE = (\[[^\]]*\]);/);
    expect(match).toBeTruthy();
    expect(JSON.parse(match![1])).toEqual([...SWELLO_EDITABLE_REMOTE_STATUSES]);
  });
});

describe("canRescheduleInline at Swello", () => {
  const swello = (over: Record<string, unknown> = {}) => ({ status: "SCHEDULED", publishTransport: "SWELLO", now: NOW, ...over });
  it("allows a post whose every live account is outside the lock", () => {
    expect(canRescheduleInline(swello({ targets: [{ status: "SCHEDULED", remoteScheduledFor: away(26 * 3_600_000) }] }))).toBe(true);
  });
  it("refuses a post with a live account inside the lock (423 at the server)", () => {
    expect(canRescheduleInline(swello({ targets: [{ status: "SCHEDULED", remoteScheduledFor: away(90 * 60_000) }] }))).toBe(false);
    expect(canRescheduleInline(swello({ status: "PENDING_APPROVAL", targets: [{ status: "PENDING_APPROVAL", remoteScheduledFor: away(90 * 60_000) }] }))).toBe(false);
  });
  it("refuses when a live account has no returned time (no receipt: 409 GROUP_NOT_CONFIRMED)", () => {
    expect(canRescheduleInline(swello({ targets: [{ status: "SCHEDULED", remoteScheduledFor: away(26 * 3_600_000) }, { status: "SCHEDULED", remoteScheduledFor: null }] }))).toBe(false);
    expect(canRescheduleInline(swello({ targets: [{ status: "SCHEDULED" }] }))).toBe(false);
  });
  it("refuses when Swello moved a live account past scheduled/queued/assigned (409 TERMINAL)", () => {
    expect(canRescheduleInline(swello({ targets: [{ status: "SCHEDULED", remoteScheduledFor: away(26 * 3_600_000), providerStatus: "in progress" }] }))).toBe(false);
    expect(canRescheduleInline(swello({ targets: [{ status: "SCHEDULED", remoteScheduledFor: away(26 * 3_600_000), providerStatus: "assigned" }] }))).toBe(true);
  });
  it("skips a dead account's time, as the server skips its schedule", () => {
    expect(canRescheduleInline(swello({ status: "FAILED", targets: [{ status: "FAILED", remoteScheduledFor: away(-60_000) }] }))).toBe(true);
  });
  it("refuses a denied post at Swello (409 POST_REJECTED) but not a denied native one", () => {
    expect(canRescheduleInline(swello({ status: "REJECTED" }))).toBe(false);
    expect(canRescheduleInline({ status: "REJECTED", publishTransport: null })).toBe(true);
  });
  it("refuses published, publishing and cancelled posts whatever the times", () => {
    for (const status of ["PUBLISHED", "PUBLISHING", "CANCELLED"]) expect(canRescheduleInline(swello({ status, targets: [{ status: "SCHEDULED", remoteScheduledFor: away(26 * 3_600_000) }] }))).toBe(false);
  });
});
