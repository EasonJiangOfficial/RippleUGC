/**
 * PATCH /api/org/members/[creatorId]/deals/[campaignId] — a community coach
 * edits a member's UGC deal (owner, 2026-10-28: "Allow me to add a targeted
 * amount of posts for their campaigns. Allow me to change details about their
 * campaign from my side since they're in my community.").
 *
 * The gate runs for real (`requireOrgMemberGate` -> `requireOrgSession`
 * against a fake DB that applies the seat query's own predicates). The deal
 * reads and the compare-and-set write run for real too, against a fake
 * `campaign` table that EVALUATES the where it is handed and throws on any
 * predicate it does not know, so a widened or reshaped filter goes red here.
 * `prisma.notification` is faked so the Silent ruling (owner 2026-10-29: no
 * notification of any kind on a coach edit) is asserted for real. Only the Drive
 * sync and the admin act-as guard are stubbed; nothing leaves the process.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const mockGuard = vi.hoisted(() => vi.fn(async (): Promise<Response | null> => null));
vi.mock("@/lib/admin/impersonation", async (orig) => ({
  ...(await orig<typeof import("@/lib/admin/impersonation")>()),
  guardAdminImpersonation: () => mockGuard(),
}));

const mockSyncDrive = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => 1));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: (...a: unknown[]) => mockSyncDrive(...a),
}));

type Seat = { userId: string; brandId: string; role: string; orgType: "BRAND" | "COMMUNITY" };
type Deal = {
  id: string;
  userId: string;
  name: string;
  description: string | null;
  dailyVideos: number;
  updatedAt: Date;
  isMaster: boolean;
  brandId: string | null;
  archivedAt: Date | null;
  masterCampaignId: string | null;
  /** Users with a live (not disconnected) account on this deal. */
  liveAccountOf: string | null;
  // Pay columns a leak would carry.
  paymentPerVideo: number;
  cpmRate: number | null;
};

const world = vi.hoisted(() => ({
  seats: [] as Seat[],
  orgs: {} as Record<string, { role: string; orgType: string; brandName: string | null; name: string | null }>,
  members: new Set<string>(),
  deals: [] as Deal[],
  notifications: [] as Record<string, unknown>[],
}));

/** Evaluates exactly the Campaign where shapes the edit path sends; anything else throws. */
function matches(d: Deal, where: Record<string, unknown>): boolean {
  for (const [key, cond] of Object.entries(where)) {
    switch (key) {
      case "id":
        if (typeof cond === "string") {
          if (d.id !== cond) return false;
        } else if (cond && typeof cond === "object" && Array.isArray((cond as { in?: unknown }).in)) {
          if (!(cond as { in: string[] }).in.includes(d.id)) return false;
        } else throw new Error(`unknown id filter ${JSON.stringify(cond)}`);
        break;
      case "userId":
      case "isMaster":
      case "brandId":
      case "archivedAt":
        if (d[key] !== cond) return false;
        break;
      case "updatedAt":
        if (!(cond instanceof Date) || d.updatedAt.getTime() !== cond.getTime()) return false;
        break;
      case "connectedAccounts": {
        const lens = (cond as { some: Record<string, unknown> }).some;
        if (Object.keys(lens).sort().join() !== "disconnectedAt,userId") {
          throw new Error(`unexpected community lens ${JSON.stringify(lens)}`);
        }
        if (lens.disconnectedAt !== null || d.liveAccountOf !== lens.userId) return false;
        break;
      }
      case "user": {
        const brandId = (cond as { creatorMemberships: { some: { brandId: string } } }).creatorMemberships.some.brandId;
        if (!world.members.has(`${brandId}|${d.userId}`)) return false;
        break;
      }
      default:
        throw new Error(`unknown Campaign where key ${key}`);
    }
  }
  return true;
}

function pick(d: Deal, select: Record<string, boolean>) {
  return Object.fromEntries(Object.keys(select).map((k) => [k, d[k as keyof Deal]]));
}

const mockPrisma = vi.hoisted(() => ({
  brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  brandMembership: { findUnique: vi.fn() },
  campaign: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  notification: { findUnique: vi.fn(), create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/org/members/[creatorId]/deals/[campaignId]/route";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { buildDailyTargetCalendar, type CalendarDeal } from "@/lib/org/daily-target-calendar";

const V1 = new Date("2026-10-27T10:00:00.000Z");
const NOW = new Date("2026-10-28T12:00:00.000Z");

function deal(over: Partial<Deal> = {}): Deal {
  return {
    id: "d-personal",
    userId: "creator-1",
    name: "Spring Push",
    description: "Hooks first",
    dailyVideos: 1,
    updatedAt: V1,
    isMaster: false,
    brandId: null,
    archivedAt: null,
    masterCampaignId: null,
    liveAccountOf: "creator-1",
    paymentPerVideo: 25,
    cpmRate: 1.5,
    ...over,
  };
}

function signIn(id: string | null, role = "CREATOR") {
  mockGetServerSession.mockResolvedValue(id ? { user: { id, role } } : null);
}

function req(
  body: unknown,
  opts: { creatorId?: string; campaignId?: string; query?: string } = {},
) {
  const creatorId = opts.creatorId ?? "creator-1";
  const campaignId = opts.campaignId ?? "d-personal";
  return [
    new NextRequest(
      `http://localhost/api/org/members/${creatorId}/deals/${campaignId}${opts.query ?? "?orgKind=community"}`,
      {
        method: "PATCH",
        body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
    ),
    { params: Promise.resolve({ creatorId, campaignId }) },
  ] as const;
}

const GOOD = { dailyVideos: 3, expectedUpdatedAt: V1.toISOString() };

function nothingWritten() {
  expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
  expect(mockPrisma.campaign.update).not.toHaveBeenCalled();
  expect(mockSyncDrive).not.toHaveBeenCalled();
  expect(mockPrisma.notification.create).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  world.seats = [];
  world.notifications = [];
  world.orgs = {
    "org-c": { role: "BRAND", orgType: "COMMUNITY", brandName: "User Generated Motion", name: null },
    "org-c2": { role: "BRAND", orgType: "COMMUNITY", brandName: "Other Community", name: null },
    "org-b": { role: "BRAND", orgType: "BRAND", brandName: "Acme", name: null },
  };
  world.members = new Set(["org-c|creator-1", "org-b|creator-1", "org-c|creator-2"]);
  world.deals = [
    deal(),
    // A replica of a standalone (admin) master: brandId null, creator-owned.
    deal({ id: "d-replica", name: "Ripple Starter", masterCampaignId: "m-1" }),
    // Brand-sponsored: the brand owns these fields.
    deal({ id: "d-sponsored", name: "Acme Q4", brandId: "org-b" }),
    // The community's own program replica (owner 2026-08-20 rule).
    deal({ id: "d-program", name: "UGM Program", brandId: "org-c" }),
    deal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-01T00:00:00Z") }),
    // The master itself and an org-root-shaped row.
    deal({ id: "d-master", name: "Master", isMaster: true }),
    deal({ id: "d-root", userId: "org-c", brandId: "org-c", liveAccountOf: "org-c" }),
    // Another member's deal.
    deal({ id: "d-other", userId: "creator-2", liveAccountOf: "creator-2", name: "Theirs" }),
    // No live account in the lens (every account disconnected).
    deal({ id: "d-unlinked", name: "Unlinked", liveAccountOf: null }),
  ];

  mockPrisma.brandTeamMember.findMany.mockImplementation(
    async (args: { where: { userId: string; role?: { in?: string[] }; brand?: { orgType?: string } } }) =>
      world.seats
        .filter((s) => s.userId === args.where.userId)
        .filter((s) => (args.where.role?.in ? args.where.role.in.includes(s.role) : true))
        .filter((s) => (args.where.brand?.orgType ? s.orgType === args.where.brand.orgType : true))
        .map((s) => ({ brandId: s.brandId, role: s.role, brand: { orgType: s.orgType } })),
  );
  mockPrisma.user.findUnique.mockImplementation(
    async ({ where }: { where: { id: string } }) => world.orgs[where.id] ?? null,
  );
  mockPrisma.brandMembership.findUnique.mockImplementation(
    async ({ where }: { where: { brandId_creatorId: { brandId: string; creatorId: string } } }) => {
      const k = where.brandId_creatorId;
      return world.members.has(`${k.brandId}|${k.creatorId}`) ? { id: "mem-1" } : null;
    },
  );
  mockPrisma.campaign.findFirst.mockImplementation(
    async ({ where, select }: { where: Record<string, unknown>; select: Record<string, boolean> }) => {
      const d = world.deals.find((x) => matches(x, where));
      return d ? pick(d, select) : null;
    },
  );
  mockPrisma.campaign.findMany.mockImplementation(
    async ({ where, select }: { where: Record<string, unknown>; select: Record<string, boolean> }) =>
      world.deals.filter((x) => matches(x, where)).map((d) => pick(d, select)),
  );
  mockPrisma.campaign.updateMany.mockImplementation(
    async ({ where, data }: { where: Record<string, unknown>; data: Partial<Deal> }) => {
      const hits = world.deals.filter((x) => matches(x, where));
      for (const d of hits) {
        if (
          data.name !== undefined &&
          world.deals.some((o) => o !== d && o.userId === d.userId && o.archivedAt === null && o.name === data.name)
        ) {
          throw Object.assign(new Error("Unique constraint failed"), {
            code: "P2002",
            meta: { target: "Campaign_userId_name_active_key" },
          });
        }
        Object.assign(d, data);
      }
      return { count: hits.length };
    },
  );
  mockPrisma.notification.findUnique.mockImplementation(
    async ({ where }: { where: { dedupeKey: string } }) =>
      world.notifications.find((n) => n.dedupeKey === where.dedupeKey) ?? null,
  );
  mockPrisma.notification.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const row = { ...data, id: `n-${world.notifications.length + 1}` };
    world.notifications.push(row);
    return { id: row.id };
  });
});

describe("PATCH · gate matrix (nothing is written on any refusal)", () => {
  it("no session -> 401", async () => {
    signIn(null);
    expect((await PATCH(...req(GOOD))).status).toBe(401);
    nothingWritten();
  });

  it.each(["EDITOR", "HEAD_EDITOR", "VA"])("a %s seat -> 403", async (role) => {
    signIn("staff-1");
    world.seats = [{ userId: "staff-1", brandId: "org-c", role, orgType: "COMMUNITY" }];
    expect((await PATCH(...req(GOOD))).status).toBe(403);
    nothingWritten();
  });

  it("the creator themself -> 403, even holding a MANAGER seat", async () => {
    signIn("creator-1");
    expect((await PATCH(...req(GOOD))).status).toBe(403);
    world.seats = [{ userId: "creator-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    expect((await PATCH(...req(GOOD))).status).toBe(403);
    nothingWritten();
  });

  it("a community the creator is not in -> 403", async () => {
    signIn("org-c2", "BRAND");
    expect((await PATCH(...req(GOOD))).status).toBe(403);
    nothingWritten();
  });

  it("orgKind=brand -> 403 (the brand twin stays read-only), even on a brand-linked roster", async () => {
    signIn("org-b", "BRAND");
    expect((await PATCH(...req(GOOD, { query: "?orgKind=brand" }))).status).toBe(403);
    // A brand claiming the community kind is refused by the org-row re-check.
    expect((await PATCH(...req(GOOD))).status).toBe(403);
    nothingWritten();
  });

  it("a duplicated or missing orgKind -> 400 before auth", async () => {
    signIn("org-c", "BRAND");
    expect((await PATCH(...req(GOOD, { query: "?orgKind=community&orgKind=community" }))).status).toBe(400);
    expect((await PATCH(...req(GOOD, { query: "" }))).status).toBe(400);
    nothingWritten();
  });

  it("an admin 'Log in as' session is refused by guardAdminImpersonation", async () => {
    signIn("org-c", "BRAND");
    mockGuard.mockResolvedValueOnce(new Response(JSON.stringify({ error: "x" }), { status: 403 }));
    expect((await PATCH(...req(GOOD))).status).toBe(403);
    expect(mockGuard).toHaveBeenCalledTimes(1);
    nothingWritten();
  });
});

describe("PATCH · which deals a coach may edit", () => {
  it.each([
    ["a personal deal", "d-personal"],
    ["a standalone-master replica", "d-replica"],
  ])("%s -> 200", async (_l, id) => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req(GOOD, { campaignId: id }));
    expect(res.status).toBe(200);
    expect(world.deals.find((d) => d.id === id)!.dailyVideos).toBe(3);
  });

  it.each([
    ["brand-sponsored", "d-sponsored"],
    ["the community program replica", "d-program"],
    ["archived", "d-archived"],
    ["a master", "d-master"],
    ["another creator's deal id", "d-other"],
    ["the org-root row", "d-root"],
    ["a deal with no live account in the lens", "d-unlinked"],
    ["an unknown id", "nope"],
  ])("%s -> 404", async (_l, id) => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req(GOOD, { campaignId: id }));
    expect(res.status).toBe(404);
    nothingWritten();
  });

  it("the 404 comes before the body is read: a bad body on a refused deal is still 404", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ paymentPerVideo: 99, expectedUpdatedAt: V1.toISOString() }, { campaignId: "d-sponsored" }));
    expect(res.status).toBe(404);
    nothingWritten();
  });
});

describe("PATCH · the strict body", () => {
  it.each([
    ["a pay key", { ...GOOD, paymentPerVideo: 99 }],
    ["a cpm key", { ...GOOD, cpmRate: 4 }],
    ["dailyVideos 0", { ...GOOD, dailyVideos: 0 }],
    ["dailyVideos 31", { ...GOOD, dailyVideos: 31 }],
    ["dailyVideos 2.5", { ...GOOD, dailyVideos: 2.5 }],
    ["an all-whitespace name", { ...GOOD, name: "   " }],
    ["an 81-char name", { ...GOOD, name: "x".repeat(81) }],
    ["a 501-char description", { ...GOOD, description: "x".repeat(501) }],
    ["no expectedUpdatedAt", { dailyVideos: 3 }],
    ["a non-ISO expectedUpdatedAt", { ...GOOD, expectedUpdatedAt: "yesterday" }],
    ["nothing to change", { expectedUpdatedAt: V1.toISOString() }],
    ["non-JSON", "not json"],
  ])("400s %s and writes nothing", async (_l, body) => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req(body));
    expect(res.status).toBe(400);
    nothingWritten();
    expect(world.deals[0]).toMatchObject({ dailyVideos: 1, paymentPerVideo: 25, cpmRate: 1.5 });
  });

  it("names the unknown key", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ ...GOOD, paymentPerVideo: 99 }));
    expect((await res.json()).error).toBe("Unknown field: paymentPerVideo");
  });
});

describe("PATCH · the write", () => {
  it("a MANAGER seat saves name, description and posts per day; the response is money-free", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const res = await PATCH(
      ...req({ name: "  Spring Push II  ", description: "", dailyVideos: 3, expectedUpdatedAt: V1.toISOString() }),
    );
    vi.useRealTimers();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      deal: { id: "d-personal", name: "Spring Push II", description: null, dailyVideos: 3, updatedAt: NOW.toISOString() },
    });
    expect(Object.keys(body.deal).sort()).toEqual(["dailyVideos", "description", "id", "name", "updatedAt"]);
    expect(JSON.stringify(body)).not.toMatch(/payment|cpm|earning|payout|amount|email|\$/i);
    expect(world.deals[0]).toMatchObject({ name: "Spring Push II", description: null, dailyVideos: 3, updatedAt: NOW });
  });

  it("the write is a compare-and-set on the version, scoped to the editable set and this org's roster", async () => {
    signIn("org-c", "BRAND");
    await PATCH(...req(GOOD));
    const where = mockPrisma.campaign.updateMany.mock.calls[0][0].where;
    expect(where).toEqual({
      userId: "creator-1",
      isMaster: false,
      connectedAccounts: { some: { userId: "creator-1", disconnectedAt: null } },
      archivedAt: null,
      brandId: null,
      id: "d-personal",
      updatedAt: V1,
      user: { creatorMemberships: { some: { brandId: "org-c" } } },
    });
    expect(Object.keys(mockPrisma.campaign.updateMany.mock.calls[0][0].data).sort()).toEqual(["dailyVideos", "updatedAt"]);
  });

  it("a stale expectedUpdatedAt -> 409 with nothing written", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ ...GOOD, expectedUpdatedAt: "2026-10-26T10:00:00.000Z" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("This UGC deal changed since you opened it.");
    nothingWritten();
  });

  it("two coaches saving the same version at once: exactly one write lands, the other 409s", async () => {
    signIn("org-c", "BRAND");
    const [a, b] = await Promise.all([
      PATCH(...req({ ...GOOD, dailyVideos: 2 })),
      PATCH(...req({ ...GOOD, dailyVideos: 5 })),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const winner = a.status === 200 ? 2 : 5;
    expect(world.deals[0].dailyVideos).toBe(winner);
    expect(mockSyncDrive).toHaveBeenCalledTimes(1);
    // Moved to the Silent ruling (owner 2026-10-29): the winning save notifies nobody.
    expect(world.notifications).toHaveLength(0);
  });

  it("the row changed between the read and the write (archived, or the member left): 0 rows, 409, no side effects", async () => {
    signIn("org-c", "BRAND");
    // The read sees the live row; the write's where no longer matches it.
    mockPrisma.campaign.findFirst.mockImplementationOnce(
      async ({ where, select }: { where: Record<string, unknown>; select: Record<string, boolean> }) => {
        const d = world.deals.find((x) => matches(x, where))!;
        const row = pick(d, select);
        world.members.delete("org-c|creator-1");
        return row;
      },
    );
    const res = await PATCH(...req(GOOD));
    expect(res.status).toBe(409);
    expect(world.deals[0].dailyVideos).toBe(1);
    expect(mockSyncDrive).not.toHaveBeenCalled();
    expect(world.notifications).toHaveLength(0);
  });

  it("a duplicate name -> 409 with the UGC deal sentence, not a 500", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ name: "Ripple Starter", expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("A UGC deal with this name already exists");
    expect(world.deals[0].name).toBe("Spring Push");
    expect(world.notifications).toHaveLength(0);
  });

  it("a save that changes nothing writes nothing and notifies nobody", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ dailyVideos: 1, name: "Spring Push", expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(200);
    nothingWritten();
  });
});

describe("PATCH · side effects", () => {
  it("Drive auto-post times follow a new posts per day; a name-only save leaves them alone", async () => {
    signIn("org-c", "BRAND");
    await PATCH(...req(GOOD));
    expect(mockSyncDrive).toHaveBeenCalledWith(["d-personal"], 3);
    mockSyncDrive.mockClear();
    const v2 = world.deals[0].updatedAt.toISOString();
    await PATCH(...req({ name: "Renamed", expectedUpdatedAt: v2 }));
    expect(mockSyncDrive).not.toHaveBeenCalled();
  });

  it("a Drive sync failure never fails the save", async () => {
    signIn("org-c", "BRAND");
    mockSyncDrive.mockRejectedValueOnce(new Error("drive down"));
    const res = await PATCH(...req(GOOD));
    expect(res.status).toBe(200);
    expect(world.deals[0].dailyVideos).toBe(3);
  });

  // Moved to the Silent ruling (owner 2026-10-29, asked "should they be told?",
  // chose "Silent"): this used to pin one in-app bell notice per save.
  it("Silent: a save creates no notification of any kind; the log names the real actor", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await PATCH(...req({ name: "Spring Push II", dailyVideos: 3, expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(200);
    expect(world.deals[0].name).toBe("Spring Push II");
    expect(world.notifications).toHaveLength(0);
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join(" ")).toMatch(/org=org-c actor=mgr-1 creator=creator-1 deal=d-personal/);
    info.mockRestore();
  });

  // Moved to the Silent ruling (owner 2026-10-29): a description save notifies nobody.
  it("a description save notifies nobody and never logs the description", async () => {
    signIn("org-c", "BRAND");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await PATCH(...req({ description: "Secret brief text", expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(200);
    expect(world.notifications).toHaveLength(0);
    expect(info.mock.calls.flat().join(" ")).not.toContain("Secret brief text");
    info.mockRestore();
  });

  it("after a save, the calendar's target is the sum of the new posts per day", async () => {
    signIn("org-c", "BRAND");
    await PATCH(...req({ ...GOOD, dailyVideos: 4 }));
    await PATCH(...req({ dailyVideos: 2, expectedUpdatedAt: V1.toISOString() }, { campaignId: "d-replica" }));
    // The calendar reads these rows through the same deal set.
    const deals: CalendarDeal[] = world.deals
      .filter((d) => ["d-personal", "d-replica"].includes(d.id))
      .map((d) => ({ id: d.id, dailyVideos: d.dailyVideos, createdAt: new Date("2026-09-01T00:00:00Z"), archivedAt: null }));
    const cal = buildDailyTargetCalendar({
      month: "2026-10",
      timeZone: "America/New_York",
      now: NOW,
      deals,
      videos: [],
    });
    expect(cal.days.find((d) => d.date === "2026-10-20")!.target).toBe(6);
  });
});

describe("View-as", () => {
  it("the middleware 403s this PATCH under the View-as cookie", () => {
    const blocked = assertNotImpersonatingMutation(
      new NextRequest("http://localhost/api/org/members/creator-1/deals/d-personal?orgKind=community", {
        method: "PATCH",
        headers: { cookie: `${IMPERSONATION_COOKIE}=tok` },
      }),
    );
    expect(blocked?.status).toBe(403);
  });

  it("is registered mutation-only (middleware-blocked) and exports no GET", async () => {
    expect(IMPERSONATION_ROUTE_CLASSES["app/api/org/members/[creatorId]/deals/[campaignId]/route.ts"]).toBe(
      "mutation-only (middleware-blocked)",
    );
    const mod = await import("@/app/api/org/members/[creatorId]/deals/[campaignId]/route");
    expect(Object.keys(mod).sort()).toEqual(["PATCH"]);
  });
});
