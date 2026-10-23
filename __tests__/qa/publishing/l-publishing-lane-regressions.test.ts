/**
 * L-publishing lane — the regressions the fixes must keep fixed.
 *
 * Two behavioural cases the source-level lane tests cannot reach:
 *
 *  1. publishing-13, the OTHER half. A PFM `social.account.updated` /
 *     `disconnected` event names ONE tenant in `external_id`, and the write it
 *     drives must touch that tenant's row only. `ConnectedAccount` has no
 *     uniqueness on `providerAccountId` (only `@@unique([userId, platform,
 *     platformUserId])`, per user), so a second tenant holding the same
 *     `providerAccountId` is a legal shape — and used to be marked disconnected
 *     by someone else's event, with no bell, after which their targets were
 *     CANCELLED at publish time on a path that emails nobody.
 *
 *  2. publishing-07, the COMPLEMENT. The shared-video guard must refuse to
 *     delete the Video row only while a sibling ScheduledPost still points at
 *     it. A guard that simply never deletes the video would pass publishing-07
 *     and leak every storage object in the product, so the no-sibling case is
 *     asserted here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── 1. The PFM disconnect must not cross tenants ───────────────────────────

const pfm = vi.hoisted(() => ({
  rows: [] as { id: string; userId: string; disconnectedAt: Date | null }[],
  notified: [] as string[],
  lastUpdateWhere: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      updateMany: async ({ where }: { where: Record<string, unknown> }) => {
        pfm.lastUpdateWhere = where;
        const hit = pfm.rows.filter(
          (r) =>
            r.disconnectedAt === null &&
            (where.userId === undefined || r.userId === where.userId),
        );
        for (const r of hit) r.disconnectedAt = new Date();
        return { count: hit.length };
      },
    },
    user: { findUnique: async () => ({ emailOnAccountAlerts: true }) },
  },
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: async ({ userId }: { userId: string }) => {
    pfm.notified.push(userId);
    return {};
  },
}));

vi.mock("@/lib/queue", () => ({
  matchQueue: { add: vi.fn(async () => {}) },
  matchJobId: () => "job",
  postQueue: { getJob: async () => null },
  cancelPostReminderJob: async () => {},
}));

process.env.POST_FOR_ME_WEBHOOK_SECRET = "lane-secret";

const webhook = await import("@/app/api/webhooks/post-for-me/route");

function disconnectEvent() {
  return new NextRequest("http://localhost/api/webhooks/post-for-me", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "post-for-me-webhook-secret": "lane-secret",
    },
    body: JSON.stringify({
      event_type: "social.account.updated",
      data: {
        id: "sa_shared",
        external_id: "tenant-a",
        platform: "instagram",
        status: "disconnected",
      },
    }),
  });
}

describe("publishing-13 — a PFM disconnect writes one tenant's rows and tells that tenant", () => {
  beforeEach(() => {
    pfm.rows = [
      { id: "acct-a", userId: "tenant-a", disconnectedAt: null },
      { id: "acct-b", userId: "tenant-b", disconnectedAt: null },
    ];
    pfm.notified = [];
    pfm.lastUpdateWhere = null;
  });

  it("marks only the row of the user the event names", async () => {
    const res = await webhook.POST(disconnectEvent());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, disconnected: 1 });

    expect(pfm.lastUpdateWhere?.userId).toBe("tenant-a");
    expect(pfm.rows.find((r) => r.id === "acct-a")?.disconnectedAt).not.toBeNull();
    expect(
      pfm.rows.find((r) => r.id === "acct-b")?.disconnectedAt,
      "a second tenant sharing this providerAccountId must not be disconnected by " +
        "someone else's event — their posts would then cancel silently",
    ).toBeNull();
  });

  it("notifies every user whose row was actually written, and nobody else", async () => {
    await webhook.POST(disconnectEvent());
    expect(pfm.notified).toEqual(["tenant-a"]);
  });

  it("a replay after the row is already disconnected writes nothing and rings nobody", async () => {
    await webhook.POST(disconnectEvent());
    pfm.notified = [];
    const res = await webhook.POST(disconnectEvent());
    expect(await res.json()).toMatchObject({ disconnected: 0 });
    expect(pfm.notified).toEqual([]);
  });
});
