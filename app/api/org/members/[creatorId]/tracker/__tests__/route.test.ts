/**
 * Tests for PATCH /api/org/members/[creatorId]/tracker — set (or clear) a
 * member's progress-tracker fields from the tracker table. Body is a PARTIAL of
 * { light, startDate, milestone, notes, phaseId } — only present keys are
 * written.
 *
 * Contract (no IDOR):
 *  - reject a missing/invalid/duplicated orgKind BEFORE auth or queries (400);
 *  - guard errors propagate; NO queries run;
 *  - per-field validation → 400 (bad light / startDate / over-long text / bad
 *    phaseId type); a body with no recognized field → 400;
 *  - the membership lookup is ALWAYS (session org, path creatorId) → 404 when
 *    the member isn't on THIS org's roster;
 *  - a non-null phaseId must belong to the SAME org → cross-org id 404s BEFORE
 *    any write;
 *  - a partial body writes ONLY the provided fields (translated to the tracker*
 *    columns); nulls clear.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findUnique: vi.fn(), update: vi.fn() },
  trackerPhase: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { PATCH } from "@/app/api/org/members/[creatorId]/tracker/route";

function stubOrg() {
  mockRequireOrgSession.mockResolvedValue({
    userId: "user-1",
    brandId: "org-A",
    teamRole: "OWNER" as const,
    error: null,
  });
}

function req(body: unknown, query = "?orgKind=brand"): NextRequest {
  return new NextRequest(
    `http://localhost/api/org/members/creator-1/tracker${query}`,
    {
      method: "PATCH",
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    },
  );
}

const params = (creatorId = "creator-1") => ({
  params: Promise.resolve({ creatorId }),
});

const PHASE = { id: "p1", label: "Ramping", sortOrder: 0 };

/** The tracker* shape the route selects back from the update. */
function updatedRow(over: Record<string, unknown> = {}) {
  return {
    trackerLight: null,
    trackerStartDate: null,
    trackerMilestone: null,
    trackerNotes: null,
    trackerPhase: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
  mockPrisma.brandMembership.update.mockResolvedValue(updatedRow());
  mockPrisma.trackerPhase.findFirst.mockResolvedValue(PHASE);
});

describe("PATCH /api/org/members/[creatorId]/tracker · orgKind + auth", () => {
  it.each([
    "",
    "?orgKind=other",
    "?orgKind=brand&orgKind=brand",
    "?orgKind=brand&orgKind=community",
  ])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await PATCH(req({ light: "GREEN" }, query), params());
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["brand", "BRAND"],
    ["community", "COMMUNITY"],
  ] as const)("resolves the explicit %s tenant", async (queryKind, sessionKind) => {
    stubOrg();
    const res = await PATCH(
      req({ light: "GREEN" }, `?orgKind=${queryKind}`),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mockRequireOrgSession).toHaveBeenCalledWith(sessionKind);
  });

  it("propagates the guard error and runs NO queries", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "x" }, { status: 401 }),
    });
    const res = await PATCH(req({ light: "GREEN" }), params());
    expect(res.status).toBe(401);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  /**
   * PHASE IS SET BY ORG STAFF. The roster card grew a phase picker
   * (components/org/OrgCreatorsRoster) whose only write path is this route, so
   * the staff rule has to hold HERE, not in whether a control was rendered.
   *
   * A creator — including one looking at their OWN card — resolves no org
   * session: `requireOrgSession` is an allowlist of the org account itself and
   * OWNER/MANAGER BrandTeamMember rows, DB-read per request (lib/brand-auth.ts,
   * covered by lib/__tests__/brand-auth.test.ts "returns 403 for CREATOR who is
   * NOT a team member"). This pins that its 403 stops a phaseId write before
   * any query, so hiding the picker is decoration and never the gate.
   */
  it("403s a NON-STAFF caller's phase write, before any query", async () => {
    mockRequireOrgSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await PATCH(
      req({ phaseId: "p1" }, "?orgKind=community"),
      params(),
    );
    expect(res.status).toBe(403);
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.trackerPhase.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/org/members/[creatorId]/tracker · validation", () => {
  it.each([
    ["invalid JSON", "{not json"],
    ["a non-object body", "42"],
    ["no recognized field", { unrelated: true }],
    ["a bad light", { light: "PURPLE" }],
    ["a non-ISO startDate", { startDate: "not-a-date" }],
    ["a milestone over 200 chars", { milestone: "x".repeat(201) }],
    ["notes over 2000 chars", { notes: "y".repeat(2001) }],
    ["a non-string phaseId", { phaseId: 42 }],
  ])("rejects %s with 400", async (_name, body) => {
    stubOrg();
    const res = await PATCH(req(body), params());
    expect(res.status).toBe(400);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/org/members/[creatorId]/tracker · tenancy", () => {
  it("404s when the creator is NOT on the session org's roster", async () => {
    stubOrg();
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await PATCH(req({ light: "GREEN" }), params("creator-of-org-B"));
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();

    const lookup = mockPrisma.brandMembership.findUnique.mock.calls[0][0];
    expect(lookup.where).toEqual({
      brandId_creatorId: { brandId: "org-A", creatorId: "creator-of-org-B" },
    });
  });

  it("404s a CROSS-ORG phaseId before any write (no IDOR)", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findFirst.mockResolvedValue(null);

    const res = await PATCH(req({ phaseId: "p-foreign" }), params());
    expect(res.status).toBe(404);
    expect(mockPrisma.brandMembership.update).not.toHaveBeenCalled();

    const lookup = mockPrisma.trackerPhase.findFirst.mock.calls[0][0];
    expect(lookup.where).toEqual({ id: "p-foreign", orgId: "org-A" });
  });
});

describe("PATCH /api/org/members/[creatorId]/tracker · writes", () => {
  it("writes ONLY the provided fields, translated to tracker* columns", async () => {
    stubOrg();
    const res = await PATCH(
      req({ light: "YELLOW", milestone: "  Ship v2  " }),
      params(),
    );
    expect(res.status).toBe(200);

    const update = mockPrisma.brandMembership.update.mock.calls[0][0];
    expect(update.where).toEqual({ id: "mem-1" });
    // Untouched fields (startDate/notes/phaseId) are absent — a true partial.
    expect(update.data).toEqual({
      trackerLight: "YELLOW",
      trackerMilestone: "Ship v2",
    });
    // No phase lookup happened (phaseId not in the body).
    expect(mockPrisma.trackerPhase.findFirst).not.toHaveBeenCalled();
  });

  it("clears fields with explicit nulls (light + phaseId, no phase lookup)", async () => {
    stubOrg();
    const res = await PATCH(req({ light: null, phaseId: null }), params());
    expect(res.status).toBe(200);

    const update = mockPrisma.brandMembership.update.mock.calls[0][0];
    expect(update.data).toEqual({ trackerLight: null, trackerPhaseId: null });
    // A null phaseId is a clear — never a definition lookup.
    expect(mockPrisma.trackerPhase.findFirst).not.toHaveBeenCalled();
  });

  it("writes a startDate as a Date translated from the ISO string", async () => {
    stubOrg();
    const res = await PATCH(req({ startDate: "2026-07-22" }), params());
    expect(res.status).toBe(200);

    const update = mockPrisma.brandMembership.update.mock.calls[0][0];
    expect(update.data.trackerStartDate).toBeInstanceOf(Date);
    expect(
      (update.data.trackerStartDate as Date).toISOString().startsWith("2026-07-22"),
    ).toBe(true);
  });

  it("assigns an own-org phase and returns the full tracker payload", async () => {
    stubOrg();
    mockPrisma.brandMembership.update.mockResolvedValue(
      updatedRow({
        trackerLight: "GREEN",
        trackerStartDate: new Date("2026-07-01T00:00:00.000Z"),
        trackerMilestone: "Hit 10 videos",
        trackerNotes: "Waiting on brand assets",
        trackerPhase: PHASE,
      }),
    );

    const res = await PATCH(req({ phaseId: "p1" }), params());
    expect(res.status).toBe(200);

    const update = mockPrisma.brandMembership.update.mock.calls[0][0];
    expect(update.data).toEqual({ trackerPhaseId: "p1" });

    const body = await res.json();
    expect(body.tracker).toEqual({
      light: "GREEN",
      startDate: "2026-07-01T00:00:00.000Z",
      milestone: "Hit 10 videos",
      notes: "Waiting on brand assets",
      phase: PHASE,
    });
  });
});
