/**
 * Owner, 2026-10-17 ("im trying to change details but it's giving me this
 * error": "An earlier change to this post is still being confirmed"). A newer
 * Change Time is never blocked by an earlier one Swello answered, an edit lost
 * in transit holds a newer one off for a short settle margin only, and the
 * newer PATCH carries the creator's full latest intent. Pure rules, injected now.
 */
import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { evaluateSwelloEditReadback, latestSwelloEditIntent, SWELLO_EDIT_SETTLE_MS, swelloAccountCaptionIntent, swelloAccountPatch, swelloEditWaitMs } from "../remote-edit";
import { swelloWaitCopy, swelloRefusalCopy } from "../refusal-copy";

const T0 = Date.parse("2026-10-17T03:00:00.000Z");
const at = (ms: number) => new Date(T0 + ms);

describe("swelloEditWaitMs: how long an earlier edit holds a newer one off", () => {
  const op = (over: Record<string, unknown>) => ({ state: "UNKNOWN", firstAttemptAt: at(0), leaseExpiresAt: at(30_000), createdAt: at(-1_000), ...over }) as Parameters<typeof swelloEditWaitMs>[0];
  it("an edit Swello never answered waits out the 2-minute margin from its attempt, then never again", () => {
    expect(SWELLO_EDIT_SETTLE_MS).toBe(2 * 60_000);
    expect(swelloEditWaitMs(op({}), at(30_000))).toBe(90_000);
    expect(swelloEditWaitMs(op({}), at(119_999))).toBe(1);
    expect(swelloEditWaitMs(op({}), at(120_000))).toBe(0);
    // Lost in transit for good: it can never lock the post.
    expect(swelloEditWaitMs(op({}), at(30 * 24 * 3_600_000))).toBe(0);
  });
  it("an edit on the wire (ATTEMPTING, lease live) waits; an expired lease follows the same margin", () => {
    expect(swelloEditWaitMs(op({ state: "ATTEMPTING" }), at(1_000))).toBe(119_000);
    expect(swelloEditWaitMs(op({ state: "ATTEMPTING" }), at(60_000))).toBe(60_000);
    expect(swelloEditWaitMs(op({ state: "ATTEMPTING" }), at(120_000))).toBe(0);
  });
  it("a parked resend lost in transit counts from the resend, not the creator's first attempt", () => {
    expect(swelloEditWaitMs(op({ firstAttemptAt: at(-10 * 60_000), leaseExpiresAt: at(30_000) }), at(31_000))).toBe(89_000);
  });
  it.each(["INTENT", "RECEIPT_PENDING", "RECEIPT_CONFIRMED", "REFUSED"])("%s never holds a newer edit off", state => {
    expect(swelloEditWaitMs(op({ state }), at(1_000))).toBe(0);
  });
  it("the refusal gives the real wait, never 'a few minutes'", () => {
    expect(swelloWaitCopy(119_000)).toBe("Your last change is still reaching the posting partner. Try again in about 2 minutes.");
    expect(swelloWaitCopy(45_000)).toBe("Your last change is still reaching the posting partner. Try again in about a minute.");
    expect(swelloRefusalCopy("MUTATION_PENDING")).toBe(swelloWaitCopy(60_000));
    for (const ms of [1, 45_000, 119_000]) expect(swelloWaitCopy(ms)).not.toMatch(/few minutes/);
  });
});

describe("latestSwelloEditIntent: the creator's full latest intent", () => {
  // Ripple keeps the post row at the last edit EVERY account confirmed; a newer
  // edit lives only in its PATCH rows' requestBody.edit until then.
  const patchOp = (revision: number, state: string, edit: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    ({ action: "PATCH", revision, state, refusalCode: null, leaseExpiresAt: null, requestBody: { edit, patch: {} }, ...over }) as Parameters<typeof latestSwelloEditIntent>[0][number];
  const timeA = "2026-10-17T20:00:00.000Z";
  it("the owner's case: A moved the time (one account still unconfirmed), B changes only the caption", () => {
    const previous = [patchOp(1, "RECEIPT_CONFIRMED", { scheduledAt: timeA }), patchOp(1, "RECEIPT_CONFIRMED", { scheduledAt: timeA }), patchOp(1, "RECEIPT_PENDING", { scheduledAt: timeA })];
    expect(latestSwelloEditIntent(previous, { description: "B" })).toEqual({ scheduledAt: timeA, description: "B" });
  });
  it.each([["unknown", "UNKNOWN"], ["attempting", "ATTEMPTING"], ["unclaimed", "INTENT"]])("an %s older edit is carried", (_label, state) => {
    expect(latestSwelloEditIntent([patchOp(1, state, { description: "A", hashtags: "#a" })], { scheduledAt: timeA })).toEqual({ description: "A", hashtags: "#a", scheduledAt: timeA });
  });
  it("a parked (429/503) or already superseded edit is carried; the newer edit wins the fields it sets", () => {
    const parked = patchOp(1, "REFUSED", { scheduledAt: timeA, description: "A" }, { refusalCode: "TEMPORARILY_UNAVAILABLE", leaseExpiresAt: at(30_000) });
    expect(latestSwelloEditIntent([parked], { description: "B" })).toEqual({ scheduledAt: timeA, description: "B" });
    const superseded = patchOp(1, "REFUSED", { scheduledAt: timeA }, { refusalCode: "SUPERSEDED" });
    expect(latestSwelloEditIntent([superseded, patchOp(2, "RECEIPT_PENDING", { scheduledAt: timeA, hashtags: "#b" })], { description: "C" })).toEqual({ scheduledAt: timeA, hashtags: "#b", description: "C" });
  });
  it("an edit every account confirmed is already the post row: nothing older than it is carried", () => {
    const previous = [patchOp(1, "REFUSED", { scheduledAt: timeA }, { refusalCode: "SUPERSEDED" }), patchOp(2, "RECEIPT_CONFIRMED", { scheduledAt: "2026-10-18T20:00:00.000Z" }), patchOp(2, "RECEIPT_CONFIRMED", { scheduledAt: "2026-10-18T20:00:00.000Z" })];
    expect(latestSwelloEditIntent(previous, { description: "C" })).toEqual({ description: "C" });
  });
  it("an edit Swello refused (the creator was told) carries nothing", () => {
    expect(latestSwelloEditIntent([patchOp(1, "REFUSED", { scheduledAt: timeA }, { refusalCode: "LOCKED" }), patchOp(1, "RECEIPT_CONFIRMED", { scheduledAt: timeA })], { description: "B" })).toEqual({ description: "B" });
    expect(latestSwelloEditIntent([patchOp(1, "REFUSED", { scheduledAt: timeA }, { refusalCode: "TEMPORARILY_UNAVAILABLE", leaseExpiresAt: null })], { description: "B" })).toEqual({ description: "B" });
  });
});

describe("evaluateSwelloEditReadback: a carried field proves nothing; the edit's own field does", () => {
  const row = (over: Record<string, unknown> = {}) => ({ id: "post-1", content_id: 11, platform: "instagram", account_id: 22, status: "queued", scheduled_for: "2026-10-17T19:30:00.000Z", caption: "B", ...over });
  const intent = (over: Record<string, unknown> = {}) => ({ remotePostId: "post-1", remoteContentId: 11, remoteAccountId: 22, platform: "instagram", patch: { scheduled_for: "2026-10-17T20:00:00.000Z", caption: "B" }, carried: ["scheduled_for"], priorScheduledTimes: ["2026-10-17T19:30:00.000Z"], priorCaptions: ["old"], ...over }) as Parameters<typeof evaluateSwelloEditReadback>[0];
  it("a carried time Swello already held (same jitter) is confirmed by the new caption", () => {
    expect(evaluateSwelloEditReadback(intent(), row())).toBe("CONFIRMED");
  });
  it("the old caption is still pending, whatever the time", () => {
    expect(evaluateSwelloEditReadback(intent(), row({ caption: "old" }))).toBe("PENDING");
  });
  it("an own caption that is a prior caption proves nothing", () => {
    expect(evaluateSwelloEditReadback(intent({ priorCaptions: ["old", "B"] }), row())).toBe("PENDING");
  });
  it("an own time Swello held before is still not proof (unchanged rule)", () => {
    expect(evaluateSwelloEditReadback(intent({ carried: undefined }), row())).toBe("PENDING");
    expect(evaluateSwelloEditReadback(intent({ carried: ["caption"], priorCaptions: ["B"] }), row({ scheduled_for: "2026-10-17T19:45:00.000Z" }))).toBe("CONFIRMED");
  });
});

describe("swelloAccountPatch: an older field goes only to the accounts that still lack it", () => {
  // Swello re-jitters (+/-60 min) every scheduled_for it receives and re-runs
  // its lock and lead checks: a caption fix must not move a confirmed time.
  const timeA = "2026-10-17T20:00:00.000Z";
  const full = { scheduled_for: timeA, caption: "B" };
  const own = ["caption"];
  const op = (revision: number, state: string, patch: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    ({ action: "PATCH", revision, state, refusalCode: null, leaseExpiresAt: null, requestBody: { patch, edit: {} }, ...over }) as Parameters<typeof swelloAccountPatch>[2][number];
  it("the owner's case: an account that confirmed A's time gets B's caption only", () => {
    expect(swelloAccountPatch(full, own, [op(1, "RECEIPT_CONFIRMED", { scheduled_for: timeA })])).toEqual({ patch: { caption: "B" }, carried: [] });
  });
  it.each([["unconfirmed", "RECEIPT_PENDING", {}], ["lost in transit", "UNKNOWN", {}], ["unclaimed", "INTENT", {}], ["superseded", "REFUSED", { refusalCode: "SUPERSEDED" }], ["parked", "REFUSED", { refusalCode: "TEMPORARILY_UNAVAILABLE", leaseExpiresAt: new Date(T0) }]])("an account whose A is %s gets A's time + B's caption", (_label, state, over) => {
    expect(swelloAccountPatch(full, own, [op(1, state, { scheduled_for: timeA }, over)])).toEqual({ patch: full, carried: ["scheduled_for"] });
  });
  it("a later confirmation covers an older superseded edit (that PATCH carried it)", () => {
    expect(swelloAccountPatch(full, own, [op(1, "REFUSED", { scheduled_for: timeA }, { refusalCode: "SUPERSEDED" }), op(2, "RECEIPT_CONFIRMED", { scheduled_for: timeA, caption: "x" })])).toEqual({ patch: { caption: "B" }, carried: [] });
  });
  it("still lacking a later edit: its carried fields are still owed", () => {
    expect(swelloAccountPatch(full, own, [op(1, "RECEIPT_CONFIRMED", { caption: "x" }), op(2, "RECEIPT_PENDING", { scheduled_for: timeA, caption: "y" }, {})])).toEqual({ patch: full, carried: ["scheduled_for"] });
  });
  it("an edit Swello refused (the creator was told) is owed nothing", () => {
    expect(swelloAccountPatch(full, own, [op(1, "REFUSED", { scheduled_for: timeA }, { refusalCode: "LOCKED" })])).toEqual({ patch: { caption: "B" }, carried: [] });
  });
  it("a field the new edit sets itself goes to every account", () => {
    const time = { scheduled_for: timeA };
    expect(swelloAccountPatch(time, ["scheduled_for"], [op(1, "RECEIPT_CONFIRMED", { scheduled_for: "2026-10-17T21:00:00.000Z" })])).toEqual({ patch: time, carried: [] });
    expect(swelloAccountPatch(time, ["scheduled_for"], [])).toEqual({ patch: time, carried: [] });
  });
});

describe("swelloAccountCaptionIntent: a later edit never reverts a caption an account confirmed", () => {
  // Revision 1 changed the description: account A confirmed it, B refused it
  // plainly (not superseded). The post row is written only when EVERY account
  // confirms, so it still holds the old description.
  const op = (revision: number, accountMappingId: string, state: string, body: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    ({ action: "PATCH", accountMappingId, revision, state, refusalCode: null, leaseExpiresAt: null, requestBody: body, ...over }) as Parameters<typeof swelloAccountCaptionIntent>[0][number];
  const rev1 = (account: string, state: string, over: Record<string, unknown> = {}) =>
    op(1, account, state, { patch: { caption: "D1 #a" }, sent: { description: "D1", hashtags: "#a" }, edit: { description: "D1" }, change: { description: "D1" } }, over);
  const previous = [rev1("A", "RECEIPT_CONFIRMED"), rev1("B", "REFUSED", { refusalCode: "INVALID_REQUEST" })];
  it("the owner's case: a hashtags-only edit keeps A's confirmed description; B (refused) falls to the post row", () => {
    expect(swelloAccountCaptionIntent(previous, { hashtags: "#b" }, "A")).toEqual({ description: "D1", hashtags: "#b" });
    expect(swelloAccountCaptionIntent(previous, { hashtags: "#b" }, "B")).toEqual({ hashtags: "#b" });
    // The group intent (the post row's next write) is unchanged.
    expect(latestSwelloEditIntent(previous, { hashtags: "#b" })).toEqual({ hashtags: "#b" });
  });
  it("the newer edit still wins the field it sets", () => {
    expect(swelloAccountCaptionIntent(previous, { description: "D2" }, "A")).toEqual({ description: "D2", hashtags: "#a" });
  });
  it("A's held description stays through a later edit A confirmed without a description of its own", () => {
    const rev2 = (account: string, sent: Record<string, unknown>) => op(2, account, "RECEIPT_CONFIRMED", { patch: { caption: "x" }, sent, edit: { hashtags: "#b" }, change: { hashtags: "#b" } });
    const later = [...previous, rev2("A", { description: "D1", hashtags: "#b" }), rev2("B", { description: "D0", hashtags: "#b" })];
    expect(swelloAccountCaptionIntent(later, { hashtags: "#c" }, "A")).toEqual({ description: "D1", hashtags: "#c" });
    expect(swelloAccountCaptionIntent(later, { hashtags: "#c" }, "B")).toEqual({ description: "D0", hashtags: "#c" });
  });
  it("an older in-flight revision never beats a newer one the account confirmed (its merged `edit` is not replayed)", () => {
    const rows = [
      op(1, "A", "REFUSED", { patch: { caption: "Dc" }, edit: { description: "Dc" }, change: { description: "Dc" } }, { refusalCode: "SUPERSEDED" }),
      op(1, "B", "REFUSED", { patch: { caption: "Dc" }, edit: { description: "Dc" }, change: { description: "Dc" } }, { refusalCode: "SUPERSEDED" }),
      op(2, "A", "RECEIPT_CONFIRMED", { patch: { caption: "Dx" }, sent: { description: "Dx", hashtags: null }, edit: { description: "Dx" }, change: { description: "Dx" } }),
      op(2, "B", "REFUSED", { patch: { caption: "Dx" }, edit: { description: "Dx" }, change: { description: "Dx" } }, { refusalCode: "INVALID_REQUEST" }),
      // Revision 3 (hashtags only) is still pending on both: its merged edit carried Dc.
      op(3, "A", "RECEIPT_PENDING", { patch: { caption: "Dx #h" }, sent: { description: "Dx", hashtags: "#h" }, edit: { description: "Dc", hashtags: "#h" }, change: { hashtags: "#h" } }),
      op(3, "B", "RECEIPT_PENDING", { patch: { caption: "Dc #h" }, sent: { description: "Dc", hashtags: "#h" }, edit: { description: "Dc", hashtags: "#h" }, change: { hashtags: "#h" } }),
    ];
    expect(swelloAccountCaptionIntent(rows, { hashtags: "#i" }, "A")).toEqual({ description: "Dx", hashtags: "#i" });
    expect(swelloAccountCaptionIntent(rows, { hashtags: "#i" }, "B")).toEqual({ description: "Dc", hashtags: "#i" });
  });
  it("a confirmed time-only PATCH holds no caption: the older confirmed caption still counts", () => {
    const rows = [...previous, op(2, "A", "RECEIPT_CONFIRMED", { patch: { scheduled_for: "2026-10-17T20:00:00.000Z" }, edit: { scheduledAt: "2026-10-17T20:00:00.000Z" }, change: { scheduledAt: "2026-10-17T20:00:00.000Z" } })];
    expect(swelloAccountCaptionIntent(rows, { hashtags: "#b" }, "A")).toEqual({ description: "D1", hashtags: "#b" });
  });
  it("a row journalled before `sent` existed holds its edit's caption fields", () => {
    const legacy = [op(1, "A", "RECEIPT_CONFIRMED", { patch: { caption: "D1" }, edit: { description: "D1" } }), op(1, "B", "REFUSED", { patch: { caption: "D1" }, edit: { description: "D1" } }, { refusalCode: "INVALID_REQUEST" })];
    expect(swelloAccountCaptionIntent(legacy, { hashtags: "#b" }, "A")).toEqual({ description: "D1", hashtags: "#b" });
  });
});
