/**
 * Tests for GET /api/org/reminders/due — the dashboard block's ONE read.
 *
 * Contract:
 *  - orgKind gating (400 before auth/queries);
 *  - *** `today` is REQUIRED and validated even though it no longer bounds the
 *    query (see the 2026-08-10 widening below) — matching every sibling
 *    org-date read's input contract costs nothing to keep. ***
 *  - *** WIDENED 2026-08-10: the predicate is `doneAt: null` ONLY — no upper
 *    bound on `dueOn`. It used to be `doneAt: null AND dueOn <= today`, which
 *    hid a reminder set for tomorrow until the day it fired (owner: "where am
 *    I supposed to see the reminder for students"). Acknowledged reminders can
 *    never re-fire; a past-due OR upcoming one never silently disappears. ***
 *  - *** scoping is ONE predicate now: `membership.brandId === session org`.
 *    The author half was REMOVED on 2026-08-09 when the owner reversed the
 *    privacy ruling ("whoever set it doesnt matter ... it should just show the
 *    reminder to whoever is logged in"). The colleague-isolation assertions in
 *    this file are therefore INVERTED — they now assert a colleague DOES see
 *    the row — while the CROSS-ORG isolation assertions are untouched, because
 *    those are still true and are now the ONLY tenant boundary this read has.
 *    Read the inversions as a record of the reversal, not as a relaxed suite. ***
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
    // Set by a DIFFERENT manager from the signed-in one on purpose: the whole
    // point of the change is that this row reaches the viewer anyway.
    createdByUserId: "manager-2",
    createdBy: { name: "Alex Manager", brandName: null },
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

  it("validates today but no longer uses it to bound the query", async () => {
    await GET(req("?orgKind=brand&today=2026-08-14"));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.dueOn,
    ).toBeUndefined();
  });
});

describe("the due predicate", () => {
  it("filters to live (undone) reminders only — no upper bound on dueOn", async () => {
    await GET(req(OK));
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    // doneAt: null — an acknowledged reminder can never re-fire.
    expect(where.doneAt).toBeNull();
    // No dueOn bound at all — an upcoming reminder must not be excluded.
    expect(where.dueOn).toBeUndefined();
  });

  it("*** WIDENED 2026-08-10: an upcoming reminder (due AFTER today) is returned, not hidden until its day ***", async () => {
    // Simulates the DB actually applying whatever `where` the route builds —
    // the previous bug lived entirely in that clause, which a plain
    // mockResolvedValue (returning a fixed array regardless of `where`) can
    // never catch. This fails on the pre-widening code (dueOn: {lte: today}
    // would filter "upcoming-1" out) and passes after.
    const dataset = [
      row({ id: "overdue-1", dueOn: "2026-08-10" }),
      row({ id: "today-1", dueOn: "2026-08-14" }),
      row({ id: "upcoming-1", dueOn: "2026-08-20" }),
    ];
    mockPrisma.creatorReminder.findMany.mockImplementation(
      async (args: { where: { dueOn?: { lte?: string } } }) => {
        const cutoff = args.where.dueOn?.lte;
        return cutoff === undefined
          ? dataset
          : dataset.filter((r) => r.dueOn <= cutoff);
      },
    );
    const body = await (await GET(req(OK))).json();
    const ids = (body.reminders as Array<{ id: string }>).map((r) => r.id);
    expect(ids).toContain("upcoming-1");
    expect(ids).toEqual(["overdue-1", "today-1", "upcoming-1"]);
  });

  it("orders soonest-due first — overdue, then today, then upcoming", async () => {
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

describe("*** scoping — the ORG, and ONLY the org ***", () => {
  it("scopes by the SESSION org through the membership relation", async () => {
    stubOrg("org-A");
    await GET(req(OK));
    expect(
      mockPrisma.creatorReminder.findMany.mock.calls[0][0].where.membership,
    ).toEqual({ brandId: "org-A" });
  });

  /**
   * INVERTED 2026-08-09. Yesterday this asserted "*** scopes to the SIGNED-IN
   * manager — a colleague's reminders are invisible ***". The owner reversed
   * that: "it's a team member on the community dashboard or brand dashboard it
   * should just show the reminder to whoever is logged in". Kept as an
   * inversion, not deleted, so the reversal is visible in the suite.
   */
  it("*** does NOT scope to the signed-in manager — colleagues share the list ***", async () => {
    stubOrg("org-A", "manager-1");
    await GET(req(OK));
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where.createdByUserId).toBeUndefined();
    expect(Object.keys(where).sort()).toEqual(["doneAt", "membership"]);
  });

  it("*** two managers on ONE org get the IDENTICAL predicate ***", async () => {
    // INVERTED: this used to assert the two predicates DIFFERED by author.
    stubOrg("org-A", "manager-1");
    await GET(req(OK));
    const a = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    vi.clearAllMocks();
    stubOrg("org-A", "manager-2");
    mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
    await GET(req(OK));
    const b = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    // Same tenant, same query: manager-2 sees exactly what manager-1 sees.
    expect(a).toEqual(b);
  });

  it("a colleague's reminder is RETURNED, not filtered out", async () => {
    stubOrg("org-A", "manager-1");
    // `row()` is authored by manager-2 — a different person from the viewer.
    mockPrisma.creatorReminder.findMany.mockResolvedValue([row()]);
    const body = await (await GET(req(OK))).json();
    expect(body.reminders).toHaveLength(1);
    expect(body.reminders[0].createdByName).toBe("Alex Manager");
    expect(body.reminders[0].createdByYou).toBe(false);
  });

  /* ── CROSS-ORG ISOLATION: UNCHANGED, AND NOW THE ONLY BOUNDARY ─────────── */

  it("*** the SAME manager at TWO orgs still gets a DIFFERENT org per dashboard ***", async () => {
    stubOrg("org-A", "manager-1");
    await GET(req(OK));
    const a = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    vi.clearAllMocks();
    stubOrg("org-B", "manager-1");
    mockPrisma.creatorReminder.findMany.mockResolvedValue([]);
    await GET(req("?orgKind=community&today=2026-08-14"));
    const b = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;

    // A manager holding a brand seat AND a community seat must never see the
    // brand's reminders on the community dashboard. With the author predicate
    // gone this is the ENTIRE tenant boundary, so it matters more, not less.
    expect(a.membership).toEqual({ brandId: "org-A" });
    expect(b.membership).toEqual({ brandId: "org-B" });
    expect(a.membership).not.toEqual(b.membership);
  });

  it("a different session org produces a different scope predicate", async () => {
    stubOrg("org-B");
    await GET(req(OK));
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where.membership).toEqual({ brandId: "org-B" });
    expect(where.membership).not.toEqual({ brandId: "org-A" });
  });

  it("the org predicate is NEVER read from the query string", async () => {
    stubOrg("org-A", "manager-1");
    // An attacker appends their target's org id; it is ignored.
    await GET(
      req(`${OK}&brandId=org-B&orgId=org-B&createdByUserId=manager-2`),
    );
    const where = mockPrisma.creatorReminder.findMany.mock.calls[0][0].where;
    expect(where.membership).toEqual({ brandId: "org-A" });
    // ...and the dropped author predicate did not come back via the URL.
    expect(where.createdByUserId).toBeUndefined();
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
        createdByName: "Alex Manager",
        createdByYou: false,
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

  /**
   * BOTH INVERTED 2026-08-09. They used to assert "*** never emits an author
   * field — the payload cannot imply org sharing ***" and "does not JOIN the
   * author relation — nothing needs it". Org sharing is now the feature, so a
   * dashboard row that does not say who set it is unattributable.
   */
  it("*** DOES emit the author's name — five reminders from three managers ***", async () => {
    mockPrisma.creatorReminder.findMany.mockResolvedValue([row()]);
    const body = await (await GET(req(OK))).json();
    expect(body.reminders[0].createdByName).toBe("Alex Manager");
    expect(body.reminders[0].createdByYou).toBe(false);
    // A NAME, never a raw teammate id.
    expect(Object.keys(body.reminders[0])).not.toContain("createdByUserId");
    expect(JSON.stringify(body)).not.toContain("manager-2");
  });

  it("*** JOINS the author relation, or createdByName is silently always null ***", async () => {
    await GET(req(OK));
    const include = mockPrisma.creatorReminder.findMany.mock.calls[0][0].include;
    expect(include).toHaveProperty("createdBy");
    // A NAME only — never email, which the org lens deliberately never exposes.
    expect(include.createdBy.select).toEqual({ name: true, brandName: true });
    expect(Object.keys(include.createdBy.select)).not.toContain("email");
  });

  it("marks the VIEWER's own reminder as theirs, so the card can say 'you'", async () => {
    stubOrg("org-A", "manager-1");
    mockPrisma.creatorReminder.findMany.mockResolvedValue([
      row({ createdByUserId: "manager-1", createdBy: { name: "Me" } }),
    ]);
    const body = await (await GET(req(OK))).json();
    expect(body.reminders[0].createdByYou).toBe(true);
  });

  it("returns an empty list, not an error, when nothing is due", async () => {
    const res = await GET(req(OK));
    expect(res.status).toBe(200);
    expect((await res.json()).reminders).toEqual([]);
  });
});
