/**
 * POST /api/campaigns/[id]/accounts with `replace: true` — the deal page's
 * Facebook Page switch (owner 2026-10-22).
 *
 * Pinned: the switch moves the deal's Page and leaves the old one connected +
 * unassigned; a Page on another deal is refused (never moved); pending posts on
 * the current Page block it; re-asking is a no-op; ownership and read-only
 * View-as are refused; without `replace` an occupied slot is still a 409.
 *
 * SIM-VS-LIVE: Prisma is an in-memory fake here. The same flow runs against a
 * real database in __tests__/qa/tenancy-and-security/facebook-page-switch.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

type Acc = {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  accessToken: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
};

const db = vi.hoisted(() => ({
  accounts: [] as Acc[],
  campaigns: [] as Array<{ id: string; userId: string; name: string; brandId: null; masterCampaignId: null }>,
  pending: {} as Record<string, number>,
  /** Every raw row lock, in order: "<sql> | <values>". */
  raw: [] as string[],
  /** Transactions started, and aborts to throw from the next ones. */
  tx: 0,
  aborts: [] as unknown[],
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function matches(a: Acc, where: any): boolean {
  for (const [k, v] of Object.entries(where)) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const val = (a as any)[k];
    if (v && typeof v === "object" && "not" in v) {
      if (val === (v as { not: unknown }).not) return false;
    } else if (val !== v) return false;
  }
  return true;
}

const mocks = vi.hoisted(() => ({ requireSession: vi.fn(), guardAdmin: vi.fn() }));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdmin(),
}));
vi.mock("@/lib/prisma", () => {
  const client = {
    campaign: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findFirst: async ({ where }: any) =>
        db.campaigns.find((c) => c.id === where.id && c.userId === where.userId) ?? null,
      findUnique: async () => null,
      findMany: async () => [],
    },
    connectedAccount: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findFirst: async ({ where }: any) => db.accounts.find((a) => matches(a, where)) ?? null,
      findUnique: async () => null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      update: async ({ where, data }: any) => {
        const a = db.accounts.find((x) => x.id === where.id)!;
        Object.assign(a, data);
        return a;
      },
    },
    postTarget: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      count: async ({ where }: any) => db.pending[where.connectedAccountId] ?? 0,
    },
    // The row locks and the Drive-folder repoint are SQL; the real database
    // proves them (facebook-page-switch.db.test.ts, and the lock order against
    // a Drive import: integration/facebook-page-switch-lock-order). Here the
    // locks are recorded, in order.
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      db.raw.push(`${strings.join("?").replace(/\s+/g, " ").trim()} | ${values.join(",")}`);
      return [];
    },
    $executeRaw: async () => 0,
  };
  return {
    prisma: {
      ...client,
      $transaction: async (fn: (tx: typeof client) => unknown) => {
        db.tx += 1;
        if (db.aborts.length) throw db.aborts.shift();
        return fn(client);
      },
    },
  };
});
vi.mock("@/lib/matching/trigger", () => ({
  triggerMatchIfCampaignCrossPlatform: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: vi.fn().mockResolvedValue({ ok: true }),
  reconcileGroupInspiration: vi.fn().mockResolvedValue({ ok: true }),
  syncBrandInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
  syncGroupInspirationForCreator: vi.fn().mockResolvedValue({ ok: true }),
}));

import { POST } from "@/app/api/campaigns/[id]/accounts/route";

const page = (id: string, campaignId: string | null, userId = "u1"): Acc => ({
  id,
  userId,
  platform: "FACEBOOK",
  username: id,
  provider: "POST_FOR_ME",
  accessToken: "enc:pfm",
  campaignId,
  disconnectedAt: null,
});

async function switchTo(accountId: string, opts: { replace?: boolean; cookie?: string; deal?: string } = {}) {
  const deal = opts.deal ?? "deal-B";
  const res = await POST(
    new NextRequest(`http://test/api/campaigns/${deal}/accounts`, {
      method: "POST",
      headers: opts.cookie ? { cookie: opts.cookie } : {},
      body: JSON.stringify({ accountId, ...(opts.replace === false ? {} : { replace: true }) }),
    }),
    { params: Promise.resolve({ id: deal }) },
  );
  return { res, body: (await res.json()) as Record<string, unknown> };
}

const byId = (id: string) => db.accounts.find((a) => a.id === id)!;

beforeEach(() => {
  mocks.requireSession.mockResolvedValue({ userId: "u1", error: null });
  mocks.guardAdmin.mockResolvedValue(null);
  db.campaigns = [
    { id: "deal-A", userId: "u1", name: "Summer Drop", brandId: null, masterCampaignId: null },
    { id: "deal-B", userId: "u1", name: "Silqé", brandId: null, masterCampaignId: null },
    { id: "deal-X", userId: "u2", name: "Not yours", brandId: null, masterCampaignId: null },
  ];
  db.accounts = [page("p1", "deal-B"), page("p2", null), page("p3", "deal-A"), page("p9", null, "u2")];
  db.pending = {};
  db.raw = [];
  db.tx = 0;
  db.aborts = [];
});

describe("Facebook Page switch", () => {
  it("moves the deal to the picked Page; the old Page stays connected and unassigned", async () => {
    const { res, body } = await switchTo("p2");

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ id: "p2", campaignId: "deal-B" });
    expect(byId("p2").campaignId).toBe("deal-B");
    expect(byId("p1")).toMatchObject({ campaignId: null, disconnectedAt: null });
  });

  it("is idempotent: picking the current Page changes nothing", async () => {
    const { res } = await switchTo("p1");

    expect(res.status).toBe(200);
    expect(byId("p1").campaignId).toBe("deal-B");
    expect(byId("p2").campaignId).toBeNull();
  });

  it("refuses a Page that is on another deal, and never moves it", async () => {
    const { res, body } = await switchTo("p3");

    expect(res.status).toBe(409);
    expect(body).toMatchObject({ code: "bound_elsewhere", campaignName: "Summer Drop" });
    expect(byId("p3").campaignId).toBe("deal-A");
    expect(byId("p1").campaignId).toBe("deal-B");
  });

  it("refuses while posts still wait to go out on the current Page", async () => {
    db.pending = { p1: 2 };
    const { res, body } = await switchTo("p2");

    expect(res.status).toBe(409);
    expect(body).toMatchObject({ code: "pending_posts", pendingCount: 2 });
    expect(body.error).toBe("2 scheduled posts use this Page");
    expect(byId("p1").campaignId).toBe("deal-B");
    expect(byId("p2").campaignId).toBeNull();
  });

  it("refuses another creator's Page (404) and another creator's deal (404)", async () => {
    expect((await switchTo("p9")).res.status).toBe(404);
    expect((await switchTo("p2", { deal: "deal-X" })).res.status).toBe(404);
    expect(byId("p9").campaignId).toBeNull();
    expect(byId("p2").campaignId).toBeNull();
  });

  it("refuses a read-only View-as session", async () => {
    const { res, body } = await switchTo("p2", { cookie: "rc_impersonate=x" });

    expect(res.status).toBe(403);
    expect(body.code).toBe("read_only_session");
    expect(byId("p2").campaignId).toBeNull();
  });

  it("refuses an admin act-as session", async () => {
    const { NextResponse } = await import("next/server");
    mocks.guardAdmin.mockResolvedValue(NextResponse.json({ error: "no" }, { status: 403 }));
    const { res } = await switchTo("p2");

    expect(res.status).toBe(403);
    expect(byId("p1").campaignId).toBe("deal-B");
  });

  it("without `replace`, an occupied slot is still a 409 and nothing moves", async () => {
    const { res } = await switchTo("p2", { replace: false });

    expect(res.status).toBe(409);
    expect(byId("p1").campaignId).toBe("deal-B");
    expect(byId("p2").campaignId).toBeNull();
  });

  it("with no Page on the deal, picking one simply attaches it", async () => {
    byId("p1").campaignId = null;
    const { res } = await switchTo("p2");

    expect(res.status).toBe(200);
    expect(byId("p2").campaignId).toBe("deal-B");
  });

  it("`replace` is the Facebook Page switch only: another platform's slot is never taken by it", async () => {
    db.accounts.push(
      { ...page("ig0", "deal-B"), platform: "INSTAGRAM" },
      { ...page("ig1", null), platform: "INSTAGRAM" },
    );
    const { res } = await switchTo("ig1");

    expect(res.status).toBe(400);
    expect(byId("ig0").campaignId).toBe("deal-B");
    expect(byId("ig1").campaignId).toBeNull();
  });
});

// Verifier, 2026-11-04: the Drive import locks the deal, then its folder,
// then the posting accounts (lib/swello/drive-settings.ts). The switch used
// to lock the Pages first and UPDATE the folder after them: a deadlock. It
// now takes the import's order.
describe("Facebook Page switch: lock order and aborts", () => {
  it("locks the deal FOR SHARE, then its Drive folders FOR UPDATE, then the Pages, in that order", async () => {
    const { res } = await switchTo("p2");
    expect(res.status).toBe(200);
    expect(db.raw).toEqual([
      `SELECT id FROM "Campaign" WHERE id = ? FOR SHARE | deal-B`,
      `SELECT id FROM "DriveWatchFolder" WHERE "campaignId" = ? AND "userId" = ? ORDER BY id FOR UPDATE | deal-B,u1`,
      `SELECT id FROM "ConnectedAccount" WHERE platform = 'FACEBOOK' AND ("userId" = ? OR "campaignId" = ?) ORDER BY id FOR UPDATE | u1,deal-B`,
    ]);
  });

  it("a deadlock on a row lock (P2010, meta.code 40P01) is replayed once, and the switch lands", async () => {
    db.aborts = [Object.assign(new Error("Raw query failed. Code: `40P01`"), { code: "P2010", meta: { code: "40P01" } })];
    const { res } = await switchTo("p2");
    expect(res.status).toBe(200);
    expect(db.tx).toBe(2);
    expect(byId("p2").campaignId).toBe("deal-B");
  });

  it("two aborts in a row: 409 'Try again', nothing moved", async () => {
    db.aborts = [
      Object.assign(new Error("write conflict"), { code: "P2034" }),
      Object.assign(new Error("deadlock detected"), { code: "40P01" }),
    ];
    const { res, body } = await switchTo("p2");
    expect(res.status).toBe(409);
    expect(body).toMatchObject({ error: "Try again", code: "conflict" });
    expect(byId("p2").campaignId).toBeNull();
    expect(byId("p1").campaignId).toBe("deal-B");
  });
});
