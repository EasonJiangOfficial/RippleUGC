import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const m = vi.hoisted(() => ({ zone: vi.fn(), create: vi.fn(), session: vi.fn(), prior: vi.fn(), existing: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: m.session }));
vi.mock("@/lib/feature-flags", () => ({ PLANNER_OPTIMISTIC_DRAFTS: true }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/lib/posts/require-linked-account-campaign", () => ({ requireLinkedAccountCampaign: async () => null }));
vi.mock("@/lib/scheduling/create", () => ({ createScheduledPostRow: (_intent: unknown, write: () => unknown) => write() }));
vi.mock("@/lib/idempotency/batch-operation-record", () => ({ findBatchOperation: m.prior, recordBatchOperation: vi.fn(), isDuplicateBatchOperation: () => false }));
vi.mock("@/lib/prisma", () => ({ prisma: { driveWatchFolder: { findFirst: m.zone }, scheduledPost: { create: m.create, findUnique: m.existing }, user: { findUnique: async () => ({ requireApprovalByDefault: false }) } } }));
import { POST } from "../route";
const req = (body = {}) => new NextRequest("http://localhost/api/posts/draft", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-07T02:00:00Z"));
  m.session.mockResolvedValue({ userId: "creator", error: null }); m.prior.mockResolvedValue(null);
  m.zone.mockResolvedValue(null);
  m.create.mockImplementation(({ data }) => ({ id: "draft", ...data, campaign: null }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
describe("draft's creator-local default morning", () => {
  it.each([
    ["Asia/Manila", "2026-09-07T02:00:00Z", "2026-09-07T01:00:00.000Z"],
    ["America/Los_Angeles", "2026-09-07T02:00:00Z", "2026-09-06T16:00:00.000Z"],
    ["Pacific/Kiritimati", "2026-09-07T12:00:00Z", "2026-09-07T19:00:00.000Z"],
    ["America/Los_Angeles", "2026-03-08T09:00:00Z", "2026-03-08T16:00:00.000Z"],
    ["America/Los_Angeles", "2026-11-01T08:30:00Z", "2026-11-01T17:00:00.000Z"],
    [null, "2026-09-07T02:00:00Z", "2026-09-07T09:00:00.000Z"],
  ])("uses %s calendar day at9am across timezone/DST (%s)", async (timezone, now, expected) => {
    vi.stubEnv("TZ", "America/New_York"); vi.setSystemTime(new Date(now));
    m.zone.mockResolvedValue(timezone ? { timezone } : null);
    const response = await POST(req());
    expect(response.status).toBe(201);
    expect(m.create.mock.calls[0][0].data.scheduledAt.toISOString()).toBe(expected);
    expect(m.zone).toHaveBeenCalledWith({ where: { userId: "creator", timezone: { not: null } }, select: { timezone: true }, orderBy: { updatedAt: "desc" } });
  });
  it("does not let the server's positive or negative timezone change the result", async () => {
    m.zone.mockResolvedValue({ timezone: "Asia/Manila" });
    for (const serverZone of ["America/Los_Angeles", "Asia/Tokyo"]) {
      vi.stubEnv("TZ", serverZone);
      expect((await POST(req())).status).toBe(201);
      expect(m.create.mock.calls.at(-1)?.[0].data.scheduledAt.toISOString()).toBe("2026-09-07T01:00:00.000Z");
    }
  });
  it("does not guess a default for an invalid saved timezone", async () => {
    m.zone.mockResolvedValue({ timezone: "Invalid/Timezone" });
    expect((await POST(req())).status).toBe(500); expect(m.create).not.toHaveBeenCalled();
  });
  it("preserves an explicit instant without reading any inferred timezone", async () => {
    const instant = "2026-10-01T22:31:17.456Z";
    const response = await POST(req({ scheduledAt: instant }));
    expect(response.status).toBe(201);
    expect(m.create.mock.calls[0][0].data.scheduledAt.toISOString()).toBe(instant);
    expect(m.zone).not.toHaveBeenCalled();
  });
  it("replays a committed draft before timezone lookup even if the lookup is down", async () => {
    m.prior.mockResolvedValue({ postId: "existing" });
    m.existing.mockResolvedValue({ id: "existing", scheduledAt: new Date("2026-01-01T01:00:00Z"), campaign: null });
    m.zone.mockRejectedValue(new Error("unavailable"));
    expect((await POST(req({ clientRef: "saved-ref" }))).status).toBe(200);
    expect(m.zone).not.toHaveBeenCalled(); expect(m.create).not.toHaveBeenCalled();
  });
  it("does not create with a guessed zone after database lookup failure", async () => {
    m.zone.mockRejectedValue(new Error("unavailable"));
    expect((await POST(req())).status).toBe(500); expect(m.create).not.toHaveBeenCalled();
  });
  it("denies unauthenticated requests before zone read or creation", async () => {
    m.session.mockResolvedValue({ error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) });
    expect((await POST(req())).status).toBe(401); expect(m.zone).not.toHaveBeenCalled(); expect(m.create).not.toHaveBeenCalled();
  });
});
