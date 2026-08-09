/**
 * Tests for GET /api/org/reminders/due — the dashboard block's ONE read.
 *
 * Contract:
 *  - orgKind gating (400 before auth/queries);
 *  - *** `today` is REQUIRED and validated. The server must never fall back to
 *    its own clock: that is the day-shift bug the whole feature is designed
 *    around, and it would be invisible when tested from a UTC machine. ***
 *  - the due predicate is `doneAt: null AND dueOn <= today` — acknowledged
 *    reminders can never re-fire, and a past-due one never silently expires;
 *  - *** scoping is TWO predicates: `createdByUserId === the signed-in user`
 *    (the owner asked to remind "whoever set the reminder", so a colleague on
 *    the same org sees nothing) AND `membership.brandId === session org` (a
 *    manager with seats at two orgs does not see one on the other's
 *    dashboard). ***
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  creatorReminder: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/org/reminders/due/route";

function stubOrg(brandId = "org-A", userId = "manager-1") {
  mockRequireOrgSession.mockResolvedValue({
    userId,
    brandId,
    teamRole: "MANAGER" as const,
    error: null,
  });
}

const req = (q: string) =>
  new NextRequest(`http://localhost/api/org/reminders/due${q}`);
const OK = "?orgKind=brand&today=2026-08-14";

function row(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    dueOn: "2026-08-14",
    body: "check in about the missed call",
    doneAt: null,
    createdAt: new Date("2026-08-01T10:00:00.000Z"),
    membership: {
      creatorId: "creator-1",
      creator: { name: "Casey Creator", image: "/img.png" },
    },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  stubOrg();
  mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
});

describe("gating", () => {
  it.each(["?today=2026-08-14", "?orgKind=x&today=2026-08-14"])(
    "400s a missing/invalid orgKind (%s) before auth or queries",
    async (q) => {
      const res = await GET(req(q));
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
    },
  );

  it("propagates a guard error without querying", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET(req(OK));
    expect(res.status).toBe(403);
    expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
  });
});

describe("*** `today` is required — no server-clock fallback ***", () => {
  it("400s when today is absent", async () => {
    const res = await GET(req("?orgKind=brand"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("today");
    expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
  });

  it.each(["2026-8-14", "14/08/2026", "2026-08-14T00:00:00Z", "2026-02-30", ""])(
    "400s the malformed today %j instead of guessing",
    async (t) => {
      const res = await GET(req(`?orgKind=brand&today=${encodeURIComponent(t)}`));
      expect(res.status).toBe(400);
      expect(mockPrisma.creatorReminder.findMany).not.toHaveBeenCalled();
    },
  );

  it("uses the CLIENT's today verbatim in the predicate", async () => {
    await GET(req("?orgKind=brand&today=2026-08-14"));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.dueOn,
    ).toEqual({ lte: "2026-08-14" });
  });

  it("a manager one day behind gets the EARLIER cutoff (no 8-hours-early fire)", async () => {
    await GET(req("?orgKind=brand&today=2026-08-13"));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.dueOn,
    ).toEqual({ lte: "2026-08-13" });
  });
});

describe("the due predicate", () => {
  it("filters to live reminders on or before today", async () => {
    await GET(req(OK));
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    // doneAt: null — an acknowledged reminder can never re-fire.
    expect(where.doneAt).toBeNull();
    // lte, not eq — a reminder missed on its day does NOT silently vanish.
    expect(where.dueOn).toEqual({ lte: "2026-08-14" });
  });

  it("orders most-overdue first", async () => {
    await GET(req(OK));
    expect(mockPrisma.creatorReminder.findMany.mock.calls[0][0].orderBy).toEqual([
      { dueOn: "asc" },
      { createdAt: "asc" },
    ]);
  });

  it("bounds the page size", async () => {
    await GET(req(OK));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].take,
    ).toBeGreaterThan(0);
  });
});

describe("*** scoping — author AND org ***", () => {
  it("scopes by the SESSION org through the membership relation", async () => {
    stubOrg("org-A");
    await GET(req(OK));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.membership,
    ).toEqual({ brandId: "org-A" });
  });

  it("*** scopes to the SIGNED-IN manager — a colleague's reminders are invisible ***", async () => {
    stubOrg("org-A", "manager-1");
    await GET(req(OK));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.createdByUserId,
    ).toBe("manager-1");
  });

  it("two managers on ONE org get DIFFERENT author predicates", async () => {
    stubOrg("org-A", "manager-1");
    await GET(req(OK));
    const a = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    vi.clearAllMocks();
    stubOrg("org-A", "manager-2");
    mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
    await GET(req(OK));
    const b = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    // Same tenant...
    expect(a.membership).toEqual(b.membership);
    // ...different audience. This is the line that keeps one manager's private
    // note about a named student off their colleague's dashboard.
    expect(a.createdByUserId).toBe("manager-1");
    expect(b.createdByUserId).toBe("manager-2");
    expect(a.createdByUserId).not.toBe(b.createdByUserId);
  });

  it("the SAME manager at TWO orgs gets a different org predicate per dashboard", async () => {
    stubOrg("org-A", "manager-1");
    await GET(req(OK));
    const a = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    vi.clearAllMocks();
    stubOrg("org-B", "manager-1");
    mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
    await GET(req("?orgKind=community&today=2026-08-14"));
    const b = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    expect(a.createdByUserId).toBe(b.createdByUserId);
    expect(a.membership).toEqual({ brandId: "org-A" });
    expect(b.membership).toEqual({ brandId: "org-B" });
  });

  it("a different session org produces a different scope predicate", async () => {
    stubOrg("org-B");
    await GET(req(OK));
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where.membership).toEqual({ brandId: "org-B" });
    expect(where.membership).not.toEqual({ brandId: "org-A" });
  });

  it("neither predicate is EVER read from the query string", async () => {
    stubOrg("org-A", "manager-1");
    // An attacker appends their target's org id and user id; both are ignored.
    await GET(
      req(`${OK}&brandId=org-B&orgId=org-B&createdByUserId=manager-2`),
    );
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where.membership).toEqual({ brandId: "org-A" });
    expect(where.createdByUserId).toBe("manager-1");
  });

  it("community orgKind resolves the COMMUNITY tenant", async () => {
    await GET(req("?orgKind=community&today=2026-08-14"));
    expect(mockRequireOrgSession).toHaveBeenCalledWith("COMMUNITY");
  });
});

describe("payload", () => {
  it("carries the creator each reminder is about, plus the verbatim dueOn", async () => {
    mockPrisma.creatorReminder.findMany.mockResolvedValue([row()]);
    const body = await (await GET(req(OK))).json();
    expect(body.reminders).toEqual([
      {
        id: "r1",
        dueOn: "2026-08-14",
        body: "check in about the missed call",
        doneAt: null,
        createdAt: "2026-08-01T10:00:00.000Z",
        creatorId: "creator-1",
        creatorName: "Casey Creator",
        creatorImage: "/img.png",
      },
    ]);
  });

  it("tolerates a nameless creator", async () => {
    mockPrisma.creatorReminder.findMany.mockResolvedValue([
      row({
        membership: { creatorId: "c9", creator: { name: null, image: null } },
      }),
    ]);
    const body = await (await GET(req(OK))).json();
    expect(body.reminders[0].creatorName).toBeNull();
  });

  it("*** never emits an author field — the payload cannot imply org sharing ***", async () => {
    mockPrisma.creatorReminder.findMany.mockResolvedValue([row()]);
    const body = await (await GET(req(OK))).json();
    expect(Object.keys(body.reminders[0])).not.toContain("createdByName");
    expect(Object.keys(body.reminders[0])).not.toContain("createdByUserId");
  });

  it("does not JOIN the author relation — nothing needs it", async () => {
    await GET(req(OK));
    const include = mockPrisma.creatorReminder.findMany.mock.calls[0][0].include;
    expect(include).not.toHaveProperty("createdBy");
  });

  it("returns an empty list, not an error, when nothing is due", async () => {
    const res = await GET(req(OK));
    expect(res.status).toBe(200);
    expect((await res.json()).reminders).toEqual([]);
  });
});
