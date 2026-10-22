import { beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ read: vi.fn(), claim: vi.fn(), charge: vi.fn(), refund: vi.fn(), queue: vi.fn(), reminder: vi.fn(), sheet: vi.fn(), resolve: vi.fn(), select: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { scheduledPost: { findUnique: m.read, updateMany: m.claim }, $transaction: async (fn: (tx: unknown) => unknown) => fn({}) } }));
vi.mock("@/lib/swello/transport-selection", () => ({ selectSwelloTransportInTx: m.select, SWELLO_PENDING_TRANSPORT: "SWELLO_PENDING" }));
vi.mock("@/lib/queue", () => ({ postQueue: { add: m.queue }, enqueuePostReminder: m.reminder }));
vi.mock("../hooks", () => ({ recordScheduledPostPublishable: m.charge, refundUnplaceableScheduledPost: m.refund }));
vi.mock("../destination", () => ({ resolvePublishDestination: m.resolve, SHEET_HANDOFF_CLAIM_DATA: { publishHandoff: "SHEET_PENDING", publishJobId: null } }));
vi.mock("@/lib/sheets/handoff-writer", () => ({ writeScheduledPostToHandoffSheet: m.sheet }));
import { enqueueScheduledPublish } from "../enqueue";
const input = { postId: "post-1", scheduledAt: new Date(Date.now() + 3600000), intent: { origin: "CREATOR_API" as const, userId: "u1", campaignId: "c1", hasVideo: true, hasTargets: true, willPublish: true, plan: "PRO" as const } };
beforeEach(() => { vi.resetAllMocks(); m.read.mockResolvedValue({ publishTransport: null }); m.claim.mockResolvedValue({ count: 1 }); m.resolve.mockResolvedValue("PUBLISH_QUEUE"); m.sheet.mockResolvedValue({ ok: true }); });
describe("enqueue stored ownership before financial and delivery effects", () => {
  // SPEC CHANGE (owner 2026-10-21, verbatim): "turn off boosted posting across
  // the board for everyone, swello is disconinuiign services". Enqueue never
  // selects Swello again: a stored boosted row is refused, and so is a row
  // Swello already owns, so neither can reach the creator's own accounts.
  it("never selects Swello for a stored boosted row; it is refused instead", async () => {
    m.read.mockResolvedValue({ publishTransport: null, premiumRail: true, publishHandoff: null, publishJobId: null });
    m.select.mockResolvedValue(true);
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(m.select).not.toHaveBeenCalled();
    for (const fn of [m.charge, m.refund, m.claim, m.resolve, m.queue, m.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  // F1 (boosted posting ended 2026-10-21): the routing now always answers the
  // normal queue, so a Boosted row that already carries a job id or a Sheet
  // handoff would go to whatever accounts its targets name. Refused too.
  it.each([
    ["a job id", { publishJobId: "post-post-1-1000", publishHandoff: null }],
    ["a Sheet handoff", { publishJobId: null, publishHandoff: "SHEET_WRITTEN" }],
    ["both", { publishJobId: "post-post-1-1000", publishHandoff: "SHEET_PUBLISHED" }],
  ])("refuses a Boosted row that already carries %s, before any charge or queue write", async (_label, owner) => {
    m.read.mockResolvedValue({ publishTransport: null, premiumRail: true, ...owner });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    for (const fn of [m.charge, m.refund, m.claim, m.resolve, m.queue, m.reminder, m.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it("refuses a handed-off row even with premiumRail false", async () => {
    m.read.mockResolvedValue({ publishTransport: null, premiumRail: false, publishHandoff: "SHEET_PENDING", publishJobId: null });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(m.queue).not.toHaveBeenCalled();
  });
  it("with SWELLO_SCHEDULE_DISPATCH_ENABLED=true a normal post never calls selectSwelloTransportInTx", async () => {
    vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED", "true");
    try {
      m.read.mockResolvedValue({ publishTransport: null, premiumRail: false, publishHandoff: null, publishJobId: null, targets: [] });
      m.select.mockResolvedValue(true);
      await expect(enqueueScheduledPublish(input)).resolves.toMatchObject({ destination: "PUBLISH_QUEUE" });
      expect(m.select).not.toHaveBeenCalled();
      expect(m.queue).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("refuses a failed new Boosted selection instead of falling back", async () => {
    m.read.mockResolvedValue({ publishTransport: null, premiumRail: true, publishHandoff: null, publishJobId: null });
    m.select.mockResolvedValue(false);
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    for (const fn of [m.charge, m.refund, m.claim, m.resolve, m.queue, m.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it.each(["UNKNOWN", undefined])("refuses %s before debit, refund or either legacy rail", async (publishTransport) => {
    m.read.mockResolvedValue({ publishTransport });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    for (const fn of [m.charge, m.refund, m.claim, m.resolve, m.queue, m.reminder, m.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it.each(["SWELLO", "SWELLO_PENDING"])("a %s row still throws LegacyTransportRefusal and is never sent anywhere", async publishTransport => {
    m.read.mockResolvedValue({ publishTransport });
    // LegacyTransportRefusal (module-private), recognised by its message.
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(m.select).not.toHaveBeenCalled();
    for (const fn of [m.charge, m.refund, m.claim, m.resolve, m.queue, m.reminder, m.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it.each(["PUBLISH_QUEUE", "EXTERNAL_SHEET"])("lost %s marker CAS sends nothing and never refunds the new owner", async (destination) => {
    m.resolve.mockResolvedValue(destination); m.claim.mockResolvedValue({ count: 0 });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(m.claim.mock.calls[0][0].where).toEqual({ id: "post-1", publishTransport: null, targets: { none: { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } } });
    for (const fn of [m.refund, m.queue, m.reminder, m.sheet]) expect(fn).not.toHaveBeenCalled();
  });
  it("does not infer deletion from an invalid undefined read result", async () => {
    m.read.mockResolvedValue(undefined);
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(m.charge).not.toHaveBeenCalled();
    expect(m.refund).not.toHaveBeenCalled();
  });
  it("keeps existing compensation for a post deleted before enqueue", async () => {
    m.read.mockResolvedValue(null);
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/removed/);
    expect(m.charge).not.toHaveBeenCalled();
    expect(m.refund).toHaveBeenCalledOnce();
    expect(m.queue).not.toHaveBeenCalled();
  });
  it("compensates a positively missing post after a lost CAS", async () => {
    m.read.mockResolvedValueOnce({ publishTransport: null }).mockResolvedValueOnce(null);
    m.claim.mockResolvedValue({ count: 0 });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/removed/);
    expect(m.refund).toHaveBeenCalledOnce();
    expect(m.queue).not.toHaveBeenCalled();
  });
  it("never treats an unreadable lost-CAS owner as permission to refund", async () => {
    m.read.mockResolvedValueOnce({ publishTransport: null }).mockRejectedValueOnce(new Error("DB unavailable"));
    m.claim.mockResolvedValue({ count: 0 });
    await expect(enqueueScheduledPublish(input)).rejects.toThrow(/legacy publishing/);
    expect(m.refund).not.toHaveBeenCalled();
  });
  it.each(["PUBLISH_QUEUE", "EXTERNAL_SHEET"])("explicit null retains %s", async (destination) => {
    m.resolve.mockResolvedValue(destination);
    await expect(enqueueScheduledPublish(input)).resolves.toMatchObject({ destination });
    expect(m.charge).toHaveBeenCalledOnce();
    expect(m.queue).toHaveBeenCalledTimes(destination === "PUBLISH_QUEUE" ? 1 : 0);
    expect(m.sheet).toHaveBeenCalledTimes(destination === "EXTERNAL_SHEET" ? 1 : 0);
  });
});
