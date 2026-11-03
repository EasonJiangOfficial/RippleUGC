/**
 * PATCH /api/org/members/[creatorId]/deals/[campaignId] — a community coach
 * edits a student's UGC deal (owner, 2026-10-28: "Allow me to add a targeted
 * amount of posts for their campaigns."; owner, 2026-11-03: "I want to be able
 * to change whatever for them ... change info about deals").
 *
 * The gate runs for real (`requireOrgMemberGate` -> `requireOrgSession`
 * against a fake DB that applies the seat query's own predicates). The deal
 * reads and the compare-and-set write run for real too, through
 * lib/campaigns/deal-write.ts, against lib/org/__tests__/coach-world.ts, a fake
 * that EVALUATES the where it is handed and throws on any predicate it does
 * not know, so a widened or reshaped filter goes red here. `prisma.notification`
 * is faked so the Silent ruling (owner 2026-10-29) is asserted for real. Only
 * the Drive sync and the admin act-as guard are stubbed.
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

vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/lib/org/__tests__/coach-world")).mockPrisma }));

import { PATCH } from "@/app/api/org/members/[creatorId]/deals/[campaignId]/route";
import { assertNotImpersonatingMutation } from "@/lib/community/mutation-guard";
import { IMPERSONATION_COOKIE } from "@/lib/community/cookie";
import { IMPERSONATION_ROUTE_CLASSES } from "@/lib/community/impersonation-route-classes";
import { buildDailyTargetCalendar, type CalendarDeal } from "@/lib/org/daily-target-calendar";
import { coachEditableDeals } from "@/lib/org/member-deal-edit";
import { DEAL_EDITABLE_FIELDS } from "@/lib/campaigns/deal-fields";
import { fakeDeal, mockPrisma, resetWorld, world } from "@/lib/org/__tests__/coach-world";

const V1 = new Date("2026-10-27T10:00:00.000Z");
const NOW = new Date("2026-10-28T12:00:00.000Z");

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
const personal = () => world.deals.find((d) => d.id === "d-personal")!;

function nothingWritten() {
  expect(mockPrisma.campaign.updateMany).not.toHaveBeenCalled();
  expect(mockPrisma.campaign.update).not.toHaveBeenCalled();
  expect(mockSyncDrive).not.toHaveBeenCalled();
  expect(mockPrisma.notification.create).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  resetWorld();
  world.deals = [
    fakeDeal({ id: "d-personal", name: "Spring Push", description: "Hooks first", paymentPerVideo: 25, cpmRate: 1.5, updatedAt: V1 }),
    // A replica of a standalone (admin) master: brandId null, creator-owned.
    fakeDeal({ id: "d-replica", name: "Ripple Starter", masterCampaignId: "m-1", updatedAt: V1 }),
    // Brand-sponsored: the brand owns these fields.
    fakeDeal({ id: "d-sponsored", name: "Acme Q4", brandId: "org-b", updatedAt: V1 }),
    // The community's own program replica (owner 2026-08-20 rule).
    fakeDeal({ id: "d-program", name: "UGM Program", brandId: "org-c", updatedAt: V1 }),
    fakeDeal({ id: "d-archived", name: "Old", archivedAt: new Date("2026-10-01T00:00:00Z"), updatedAt: V1 }),
    // The master itself and an org-root-shaped row.
    fakeDeal({ id: "d-master", name: "Master", isMaster: true, updatedAt: V1 }),
    fakeDeal({ id: "d-root", userId: "org-c", brandId: "org-c", updatedAt: V1 }),
    // Another member's deal.
    fakeDeal({ id: "d-other", userId: "creator-2", name: "Theirs", updatedAt: V1 }),
    // No account at all: a deal the coach just made looks like this.
    fakeDeal({ id: "d-unlinked", name: "Unlinked", updatedAt: V1 }),
  ];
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
    expect((await PATCH(...req({ ...GOOD, paymentPerVideo: 99 }))).status).toBe(403);
    expect(mockGuard).toHaveBeenCalledTimes(1);
    nothingWritten();
  });
});

describe("PATCH · which deals a coach may edit", () => {
  // Changed 2026-11-03 (D2): a deal with no account is now editable, because a
  // deal the coach just created has none. It used to be a 404.
  it.each([
    ["a personal deal", "d-personal"],
    ["a standalone-master replica", "d-replica"],
    ["a deal with no account at all", "d-unlinked"],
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
    ["an unknown id", "nope"],
  ])("%s -> 404", async (_l, id) => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req(GOOD, { campaignId: id }));
    expect(res.status).toBe(404);
    nothingWritten();
  });

  it("the 404 comes before the body is read: a bad body on a refused deal is still 404", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ budgetCap: 99, expectedUpdatedAt: V1.toISOString() }, { campaignId: "d-sponsored" }));
    expect(res.status).toBe(404);
    nothingWritten();
  });
});

describe("PATCH · the strict body", () => {
  it.each([
    // Changed 2026-11-03 (D1 + D4): pay keys are editable now, so the unknown
    // keys here are the ones still outside the editable set.
    ["budgetCap (org masters only)", { ...GOOD, budgetCap: 99 }],
    ["the creator's private notes", { ...GOOD, notes: "x" }],
    ["an ownership key", { ...GOOD, brandId: "org-b" }],
    ["dailyVideos 0", { ...GOOD, dailyVideos: 0 }],
    ["dailyVideos 31", { ...GOOD, dailyVideos: 31 }],
    ["dailyVideos 2.5", { ...GOOD, dailyVideos: 2.5 }],
    ["an all-whitespace name", { ...GOOD, name: "   " }],
    ["an 81-char name", { ...GOOD, name: "x".repeat(81) }],
    ["a 501-char description", { ...GOOD, description: "x".repeat(501) }],
    ["a negative pay rate", { ...GOOD, paymentPerVideo: -1 }],
    ["six hashtags", { ...GOOD, defaultHashtags: "#a #b #c #d #e #f" }],
    ["no expectedUpdatedAt", { dailyVideos: 3 }],
    ["a non-ISO expectedUpdatedAt", { ...GOOD, expectedUpdatedAt: "yesterday" }],
    ["nothing to change", { expectedUpdatedAt: V1.toISOString() }],
    ["non-JSON", "not json"],
  ])("400s %s and writes nothing", async (_l, body) => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req(body));
    expect(res.status).toBe(400);
    nothingWritten();
    expect(personal()).toMatchObject({ dailyVideos: 1, paymentPerVideo: 25, cpmRate: 1.5 });
  });

  it("names the unknown key", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ ...GOOD, budgetCap: 99 }));
    expect((await res.json()).error).toBe("Unknown field: budgetCap");
  });
});

describe("PATCH · the write", () => {
  it("a MANAGER seat saves name, description and posts per day; the response is the full deal", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const res = await PATCH(
      ...req({ name: "  Spring Push II  ", description: "", dailyVideos: 3, expectedUpdatedAt: V1.toISOString() }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.deal).toMatchObject({ id: "d-personal", name: "Spring Push II", description: "", dailyVideos: 3 });
    expect(body.deal.updatedAt).toBe(personal().updatedAt.toISOString());
    expect(body.deal.updatedAt).not.toBe(V1.toISOString());
    // Changed 2026-11-03 (D1 + D4): every editable field rides the response,
    // pay included. Still no private notes, no budget cap, no email.
    expect(Object.keys(body.deal).sort()).toEqual(["id", "updatedAt", ...DEAL_EDITABLE_FIELDS].sort());
    expect(JSON.stringify(body)).not.toMatch(/notes|budgetCap|email|earning|payout/i);
    expect(personal()).toMatchObject({ name: "Spring Push II", description: "", dailyVideos: 3 });
  });

  it("a pay field round-trips: written, returned, and read back in dealTerms", async () => {
    signIn("org-c", "BRAND");
    const pay = {
      paymentPerVideo: 40,
      cpmRate: 2.5,
      viewBonuses: [{ views: 10000, bonus: 15 }],
      retainerEnabled: true,
      retainerAmount: 200,
    };
    const res = await PATCH(...req({ ...pay, expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(200);
    expect((await res.json()).deal).toMatchObject(pay);
    expect(personal()).toMatchObject(pay);
    const [read] = (await coachEditableDeals({ orgId: "org-c", orgKind: "COMMUNITY" }, "creator-1")).filter(
      (d) => d.id === "d-personal",
    );
    expect(read).toMatchObject(pay);
  });

  it("the write is a compare-and-set on the version, scoped to the editable set and this org's roster", async () => {
    signIn("org-c", "BRAND");
    await PATCH(...req(GOOD));
    const { where, data } = mockPrisma.campaign.updateMany.mock.calls[0][0];
    expect(where).toEqual({
      id: "d-personal",
      userId: "creator-1",
      AND: [
        {
          userId: "creator-1",
          isMaster: false,
          brandId: null,
          archivedAt: null,
          user: { creatorMemberships: { some: { brandId: "org-c" } } },
        },
      ],
      updatedAt: V1,
    });
    // Only the changed field is written.
    expect(Object.keys(data)).toEqual(["dailyVideos"]);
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
    expect(personal().dailyVideos).toBe(winner);
    expect(mockSyncDrive).toHaveBeenCalledTimes(1);
    // Silent ruling (owner 2026-10-29): the winning save notifies nobody.
    expect(world.notifications).toHaveLength(0);
  });

  it("the row changed between the read and the write (the member left): 409, no side effects", async () => {
    signIn("org-c", "BRAND");
    const realFindFirst = mockPrisma.campaign.findFirst.getMockImplementation()!;
    // The coach's read sees the live row; the student then leaves the roster.
    mockPrisma.campaign.findFirst.mockImplementationOnce(async (args) => {
      const row = await realFindFirst(args);
      world.members.delete("org-c|creator-1");
      return row;
    });
    const res = await PATCH(...req(GOOD));
    expect(res.status).toBe(409);
    expect(personal().dailyVideos).toBe(1);
    expect(mockSyncDrive).not.toHaveBeenCalled();
    expect(world.notifications).toHaveLength(0);
  });

  it("a duplicate name -> 409 with the UGC deal sentence, not a 500", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(...req({ name: "Ripple Starter", expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("A UGC deal with this name already exists");
    expect(personal().name).toBe("Spring Push");
    expect(world.notifications).toHaveLength(0);
  });

  it("a save that changes nothing writes nothing and notifies nobody", async () => {
    signIn("org-c", "BRAND");
    const res = await PATCH(
      ...req({ dailyVideos: 1, name: "Spring Push", paymentPerVideo: 25, expectedUpdatedAt: V1.toISOString() }),
    );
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
    const v2 = personal().updatedAt.toISOString();
    await PATCH(...req({ name: "Renamed", expectedUpdatedAt: v2 }));
    expect(personal().name).toBe("Renamed");
    expect(mockSyncDrive).not.toHaveBeenCalled();
  });

  it("a Drive sync failure never fails the save", async () => {
    signIn("org-c", "BRAND");
    mockSyncDrive.mockRejectedValueOnce(new Error("drive down"));
    const res = await PATCH(...req(GOOD));
    expect(res.status).toBe(200);
    expect(personal().dailyVideos).toBe(3);
  });

  // Silent ruling (owner 2026-10-29, asked "should they be told?", chose "Silent").
  it("Silent: a save creates no notification of any kind; the log names the real actor", async () => {
    signIn("mgr-1");
    world.seats = [{ userId: "mgr-1", brandId: "org-c", role: "MANAGER", orgType: "COMMUNITY" }];
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const res = await PATCH(...req({ name: "Spring Push II", paymentPerVideo: 30, expectedUpdatedAt: V1.toISOString() }));
    expect(res.status).toBe(200);
    expect(personal().name).toBe("Spring Push II");
    expect(world.notifications).toHaveLength(0);
    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    const logged = info.mock.calls.flat().join(" ");
    expect(logged).toMatch(/org=org-c actor=mgr-1 creator=creator-1 deal=d-personal fields=name,paymentPerVideo/);
    // Field names only, never values.
    expect(logged).not.toContain("30");
    info.mockRestore();
  });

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
    const deals: CalendarDeal[] = world.deals
      .filter((d) => ["d-personal", "d-replica"].includes(d.id))
      .map((d) => ({ id: d.id, dailyVideos: d.dailyVideos as number, createdAt: new Date("2026-09-01T00:00:00Z"), archivedAt: null }));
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
