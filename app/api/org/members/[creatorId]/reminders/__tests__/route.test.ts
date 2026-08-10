/**
 * Tests for GET+POST /api/org/members/[creatorId]/reminders — the TEAM's
 * per-creator reminder list.
 *
 * Contract:
 *  - reject a missing/invalid/duplicated orgKind BEFORE auth or any query (400);
 *  - guard errors propagate; NO queries run;
 *  - the membership lookup is ALWAYS keyed on (SESSION org, path creatorId) →
 *    404 when the creator isn't on THIS org's roster, before any read/write;
 *  - *** SCOPING IS ONE PREDICATE: the membership id resolved from the SESSION
 *    org, which IS (org × creator), so a second org sharing the same creator
 *    still sees nothing. The AUTHOR predicate that used to ride alongside it was
 *    removed on 2026-08-09 when the owner reversed the privacy ruling ("whoever
 *    set it doesnt matter ... it should just show the reminder to whoever is
 *    logged in"). The colleague-isolation assertions below are INVERTED
 *    accordingly; the CROSS-ORG ones are untouched and now carry the whole
 *    tenant boundary on their own. ***
 *  - POST: 400 on a bad date / empty / over-long body; the live-reminder cap,
 *    now counted ORG-WIDE per creator rather than per author;
 *    createdByUserId is the SESSION user (org.userId) as ATTRIBUTION, never
 *    org.brandId;
 *  - the stored dueOn is the verbatim "YYYY-MM-DD" string, never a Date.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findUnique: vi.fn() },
  creatorReminder: { findMany: vi.fn(), create: vi.fn(), count: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, POST } from "@/app/api/org/members/[creatorId]/reminders/route";
import { MAX_LIVE_REMINDERS_PER_CREATOR } from "@/lib/org/creator-reminders";

function stubOrg(over: Partial<{ userId: string; brandId: string }> = {}) {
  mockRequireOrgSession.mockResolvedValue({
    userId: over.userId ?? "manager-1",
    brandId: over.brandId ?? "org-A",
    teamRole: "MANAGER" as const,
    error: null,
  });
}

const url = (q = "?orgKind=brand") =>
  `http://localhost/api/org/members/creator-1/reminders${q}`;
const getReq = (q = "?orgKind=brand") => new NextRequest(url(q));
const postReq = (body: unknown, q = "?orgKind=brand") =>
  new NextRequest(url(q), {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
const params = (creatorId = "creator-1") => ({
  params: Promise.resolve({ creatorId }),
});

function row(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    dueOn: "2026-08-14",
    body: "check in about the missed call",
    doneAt: null,
    createdAt: new Date("2026-08-01T10:00:00.000Z"),
    createdBy: { name: "Morgan Manager" },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  stubOrg();
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-A" });
  mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
  mockPrisma.creatorReminder.count.mockResolvedValue(0);
  mockPrisma.creatorReminder.create.mockResolvedValue(row());
});

describe("orgKind + auth gating", () => {
  it.each(["", "?orgKind=other", "?orgKind=brand&orgKind=community"])(
    "GET rejects a missing/invalid orgKind (%s) before auth or queries",
    async (q) => {
      const res = await GET(getReq(q), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
      expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
    },
  );

  it.each(["", "?orgKind=other"])(
    "POST rejects a missing/invalid orgKind (%s) before auth or queries",
    async (q) => {
      const res = await POST(postReq({ dueOn: "2026-08-14", body: "x" }, q), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.creatorReminder.create).not.toHaveBeenCalled();
    },
  );

  it("maps orgKind=community to the COMMUNITY tenant, not the brand-preferred default", async () => {
    await GET(getReq("?orgKind=community"), params());
    expect(mockRequireOrgSession).toHaveBeenCalledWith("COMMUNITY");
  });

  it("propagates a guard error without querying", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET(getReq(), params());
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
  });

  it("404s when the creator is not on THIS org's roster, before any read", async () => {
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(getReq(), params("stranger"));
    expect(res.status).toBe(404);
    expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
  });

  it("404s a POST for a non-member before any write", async () => {
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await POST(
      postReq({ dueOn: "2026-08-14", body: "x" }),
      params("stranger"),
    );
    expect(res.status).toBe(404);
    expect(mockPrisma.creatorReminder.create).not.toHaveBeenCalled();
  });
});

describe("*** org scoping — a second org sees NOTHING ***", () => {
  it("resolves the membership from the SESSION org, never from the request", async () => {
    stubOrg({ brandId: "org-A" });
    await GET(getReq(), params("creator-1"));
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: "org-A", creatorId: "creator-1" } },
      }),
    );
  });

  it("reads rows hanging off that membership id — the membership IS the tenant", async () => {
    stubOrg({ brandId: "org-A", userId: "manager-1" });
    await GET(getReq(), params());
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where.membershipId).toBe("mem-A");
    // INVERTED 2026-08-09: this line used to assert
    // `where.createdByUserId === "manager-1"`.
    expect(where.createdByUserId).toBeUndefined();
  });

  it("two orgs sharing ONE creator resolve DIFFERENT memberships and see disjoint rows", async () => {
    // Org A wrote a reminder about creator-1.
    stubOrg({ brandId: "org-A" });
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-A" });
    mockPrisma.creatorReminder.findMany.mockResolvedValue([
      row({ id: "rA", body: "org A private note" }),
    ]);
    const resA = await GET(getReq(), params("creator-1"));
    const bodyA = await resA.json();
    expect(bodyA.reminders).toHaveLength(1);
    expect(bodyA.reminders[0].body).toBe("org A private note");

    // Org B shares the SAME creator. Its membership row is a different row, so
    // the query it issues can never match org A's reminders.
    vi.clearAllMocks();
    stubOrg({ brandId: "org-B", userId: "manager-2" });
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-B" });
    // The DB returns nothing for mem-B — modelled here, and structurally
    // guaranteed because CreatorReminder.membershipId is an FK to a row that is
    // UNIQUE per (brandId, creatorId).
    mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
    const resB = await GET(getReq(), params("creator-1"));
    const bodyB = await resB.json();

    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: "org-B", creatorId: "creator-1" } },
      }),
    );
    const whereB = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(whereB.membershipId).toBe("mem-B");
    expect(whereB.membershipId).not.toBe("mem-A");
    expect(bodyB.reminders).toEqual([]);
  });

  it("writes are keyed on the session org's membership id too", async () => {
    stubOrg({ brandId: "org-B", userId: "manager-2" });
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-B" });
    await POST(postReq({ dueOn: "2026-08-14", body: "note" }), params());
    expect(mockPrisma.creatorReminder.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ membershipId: "mem-B" }),
      }),
    );
  });
});

/**
 * INVERTED WHOLESALE, 2026-08-09. This block was titled "*** owner scoping — a
 * COLLEAGUE on the SAME org sees NOTHING ***" and asserted exactly that. The
 * owner reversed the ruling the day after it shipped (PR #1272):
 *
 *   "it should just set the reminder on the creator, whoever set it doesnt
 *    matter because it's a team member on the community dashboard or brand
 *    dashboard it should just show the reminder to whoever is logged in"
 *
 * The assertions are inverted rather than deleted so the reversal is legible
 * here instead of looking like somebody quietly dropped a privacy guard.
 */
describe("*** org visibility — a COLLEAGUE on the SAME org sees EVERYTHING ***", () => {
  it("two managers of ONE org, same creator: BOTH reads are identical", async () => {
    // Manager 1 sets a reminder about creator-1 at org-A.
    stubOrg({ brandId: "org-A", userId: "manager-1" });
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-A" });
    mockPrisma.creatorReminder.findMany.mockResolvedValue([
      row({ id: "rA", body: "they seemed upset — check in gently" }),
    ]);
    const res1 = await GET(getReq(), params("creator-1"));
    expect((await res1.json()).reminders).toHaveLength(1);
    const where1 = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    // Manager 2 is on the SAME org, viewing the SAME creator, and is served the
    // SAME query — so manager-1's reminder reaches them.
    vi.clearAllMocks();
    stubOrg({ brandId: "org-A", userId: "manager-2" });
    mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-A" });
    mockPrisma.creatorReminder.findMany.mockResolvedValue([
      row({ id: "rA", body: "they seemed upset — check in gently" }),
    ]);
    const res2 = await GET(getReq(), params("creator-1"));

    const where2 = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where2).toEqual(where1);
    expect(where2.membershipId).toBe("mem-A");
    expect(where2.createdByUserId).toBeUndefined();
    const body2 = await res2.json();
    expect(body2.reminders).toHaveLength(1);
    expect(body2.reminders[0].body).toBe("they seemed upset — check in gently");
  });

  it("...and the colleague's row is ATTRIBUTED, not anonymous", async () => {
    stubOrg({ brandId: "org-A", userId: "manager-2" });
    mockPrisma.creatorReminder.findMany.mockResolvedValue([
      row({ createdByUserId: "manager-1", createdBy: { name: "Morgan Manager" } }),
    ]);
    const body = await (await GET(getReq(), params())).json();
    expect(body.reminders[0].createdByName).toBe("Morgan Manager");
    expect(body.reminders[0].createdByYou).toBe(false);
    // A name, never a teammate's raw id.
    expect(JSON.stringify(body)).not.toContain("manager-1");
  });

  it("the GET JOINS the author, or every name would silently be null", async () => {
    await GET(getReq(), params());
    const include = mockPrisma.creatorReminder.findMany.mock.calls[0][0].include;
    expect(include.createdBy.select).toEqual({ name: true, brandName: true });
  });

  it("*** the per-creator cap now counts the WHOLE ORG's live reminders ***", async () => {
    // INVERTED: this used to assert the count was filtered to
    // `createdByUserId: "manager-2"` ("counts only MY live reminders"). A
    // per-author cap cannot bound a shared card — five managers could stack
    // 5 × MAX live reminders on one person.
    stubOrg({ brandId: "org-A", userId: "manager-2" });
    await POST(postReq({ dueOn: "2026-08-14", body: "x" }), params());
    expect(mockPrisma.creatorReminder.count).toHaveBeenCalledWith({
      where: {
        membershipId: "mem-A",
        doneAt: null,
      },
    });
  });

  it("the org predicate is NEVER read from the query string", async () => {
    stubOrg({ brandId: "org-A", userId: "manager-2" });
    await GET(
      getReq("?orgKind=brand&createdByUserId=manager-1&brandId=org-B"),
      params(),
    );
    expect(mockPrisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          brandId_creatorId: { brandId: "org-A", creatorId: "creator-1" },
        },
      }),
    );
    // ...and the dropped author predicate did not come back in via the URL.
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.createdByUserId,
    ).toBeUndefined();
  });
});

describe("GET listing", () => {
  it("hides acknowledged reminders by default", async () => {
    await GET(getReq(), params());
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.doneAt,
    ).toBeNull();
  });

  it("includes acknowledged ones with includeDone=1", async () => {
    await GET(getReq("?orgKind=brand&includeDone=1"), params());
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty("doneAt");
  });

  it("orders live-first then soonest due", async () => {
    await GET(getReq(), params());
    expect(mockPrisma.creatorReminder.findMany.mock.calls[0][0].orderBy).toEqual([
      { doneAt: "asc" },
      { dueOn: "asc" },
      { createdAt: "asc" },
    ]);
  });

  it("returns dueOn as the verbatim wall-clock string", async () => {
    mockPrisma.creatorReminder.findMany.mockResolvedValue([row()]);
    const body = await (await GET(getReq(), params())).json();
    expect(body.reminders[0].dueOn).toBe("2026-08-14");
  });
});

describe("POST validation + stamping", () => {
  it("400s an invalid JSON body", async () => {
    const res = await POST(postReq("not json"), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ body: "x" }, "missing dueOn"],
    [{ dueOn: "2026-13-01", body: "x" }, "impossible month"],
    [{ dueOn: "2026-02-30", body: "x" }, "impossible day"],
    [{ dueOn: "2026-08-14T00:00:00Z", body: "x" }, "an instant, not a date"],
    [{ dueOn: "2026-08-14" }, "missing body"],
    [{ dueOn: "2026-08-14", body: "   " }, "blank body"],
  ])("400s %j (%s) without writing", async (payload, _why) => {
    const res = await POST(postReq(payload), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.create).not.toHaveBeenCalled();
  });

  it("400s an over-long body without writing", async () => {
    const res = await POST(
      postReq({ dueOn: "2026-08-14", body: "x".repeat(2001) }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.create).not.toHaveBeenCalled();
  });

  it("stamps createdByUserId as the SESSION user, never the org id", async () => {
    stubOrg({ userId: "manager-7", brandId: "org-A" });
    await POST(postReq({ dueOn: "2026-08-14", body: "note" }), params());
    const data = mockPrisma.creatorReminder.create.mock.calls[0][0].data;
    expect(data.createdByUserId).toBe("manager-7");
    expect(data.createdByUserId).not.toBe("org-A");
  });

  it("stores dueOn as the verbatim STRING, never converted to a Date", async () => {
    await POST(postReq({ dueOn: "2026-08-14", body: "note" }), params());
    const data = mockPrisma.creatorReminder.create.mock.calls[0][0].data;
    expect(data.dueOn).toBe("2026-08-14");
    expect(data.dueOn).not.toBeInstanceOf(Date);
  });

  it("trims the body before storing", async () => {
    await POST(postReq({ dueOn: "2026-08-14", body: "  note  " }), params());
    expect(mockPrisma.creatorReminder.create.mock.calls[0][0].data.body).toBe(
      "note",
    );
  });

  it("stores untrusted markup verbatim (React escapes at render)", async () => {
    const raw = '<img src=x onerror="alert(1)">';
    await POST(postReq({ dueOn: "2026-08-14", body: raw }), params());
    expect(mockPrisma.creatorReminder.create.mock.calls[0][0].data.body).toBe(raw);
  });

  it("ACCEPTS a past date — backdating means 'this is already overdue'", async () => {
    const res = await POST(
      postReq({ dueOn: "2020-01-01", body: "overdue thing" }),
      params(),
    );
    expect(res.status).toBe(201);
    expect(mockPrisma.creatorReminder.create).toHaveBeenCalled();
  });

  it("400s once the live-reminder cap is reached, counting only UNDONE rows", async () => {
    mockPrisma.creatorReminder.count.mockResolvedValue(
      MAX_LIVE_REMINDERS_PER_CREATOR,
    );
    const res = await POST(postReq({ dueOn: "2026-08-14", body: "x" }), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.creatorReminder.create).not.toHaveBeenCalled();
    // `createdByUserId: "manager-1"` was part of this object until 2026-08-09 —
    // the cap is org-wide per creator now, because the card it bounds is shared.
    expect(mockPrisma.creatorReminder.count).toHaveBeenCalledWith({
      where: {
        membershipId: "mem-A",
        doneAt: null,
      },
    });
  });

  it("allows the write one under the cap", async () => {
    mockPrisma.creatorReminder.count.mockResolvedValue(
      MAX_LIVE_REMINDERS_PER_CREATOR - 1,
    );
    const res = await POST(postReq({ dueOn: "2026-08-14", body: "x" }), params());
    expect(res.status).toBe(201);
  });
});

describe("privacy — this surface never notifies the creator", () => {
  it("POST touches no notification/email/discord machinery", async () => {
    // The route module only ever reaches for prisma + the org guard; the mocked
    // prisma surface here has exactly two models on it, so any attempt to write
    // a Notification row would throw rather than pass silently.
    const res = await POST(postReq({ dueOn: "2026-08-14", body: "x" }), params());
    expect(res.status).toBe(201);
    expect(Object.keys(mockPrisma)).toEqual([
      "brandMembership",
      "creatorReminder",
    ]);
  });
});
