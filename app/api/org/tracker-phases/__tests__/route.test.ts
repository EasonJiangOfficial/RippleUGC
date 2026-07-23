/**
 * Tests for GET/POST /api/org/tracker-phases (org-custom progress-tracker
 * phases). Clones the member-statuses collection contract — phases have a label
 * only (no color).
 *
 * Contract:
 *  - both handlers reject a missing/invalid/duplicated orgKind BEFORE auth or
 *    queries (400), via the shared exactly-one-value parser;
 *  - both propagate the requireOrgSession error (401/403) and run NO queries;
 *  - GET lists ONLY the session org's phases, sortOrder asc;
 *  - POST validates label (trimmed, 1–40) → 400;
 *  - duplicate labels per org are rejected CASE-INSENSITIVELY → 409;
 *  - at most 20 phases per org → 400 at the cap;
 *  - sortOrder = insertion order (max existing + 1);
 *  - the orgId is ALWAYS session-resolved — the client can never supply it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireOrgSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: (...args: unknown[]) => mockRequireOrgSession(...args),
}));

const mockPrisma = vi.hoisted(() => ({
  trackerPhase: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, POST } from "@/app/api/org/tracker-phases/route";

const orgOk = {
  userId: "user-1",
  brandId: "org-A",
  teamRole: "OWNER" as const,
  error: null,
};

function stubOrg() {
  mockRequireOrgSession.mockResolvedValue(orgOk);
}

function stubOrgError(status: number) {
  mockRequireOrgSession.mockResolvedValue({
    userId: null,
    brandId: null,
    teamRole: null,
    error: NextResponse.json({ error: "nope" }, { status }),
  });
}

function getReq(query = "?orgKind=brand"): NextRequest {
  return new NextRequest(`http://localhost/api/org/tracker-phases${query}`);
}

function postReq(body: unknown, query = "?orgKind=brand"): NextRequest {
  return new NextRequest(`http://localhost/api/org/tracker-phases${query}`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function phase(id: string, label: string, sortOrder: number) {
  return { id, label, sortOrder };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.trackerPhase.findMany.mockResolvedValue([]);
  mockPrisma.trackerPhase.create.mockImplementation(
    (args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: "new-phase",
        label: args.data.label,
        sortOrder: args.data.sortOrder,
      }),
  );
});

describe("GET /api/org/tracker-phases", () => {
  it.each([
    "",
    "?orgKind=other",
    "?orgKind=brand&orgKind=brand",
    "?orgKind=community&orgKind=community",
    "?orgKind=brand&orgKind=community",
    "?orgKind=community&orgKind=brand",
  ])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await GET(getReq(query));
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.trackerPhase.findMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["brand", "BRAND"],
    ["community", "COMMUNITY"],
  ] as const)("resolves the explicit %s tenant", async (queryKind, sessionKind) => {
    stubOrg();
    const res = await GET(getReq(`?orgKind=${queryKind}`));
    expect(res.status).toBe(200);
    expect(mockRequireOrgSession).toHaveBeenCalledWith(sessionKind);
  });

  it("propagates the guard error and runs NO queries", async () => {
    stubOrgError(401);
    const res = await GET(getReq());
    expect(res.status).toBe(401);
    expect(mockPrisma.trackerPhase.findMany).not.toHaveBeenCalled();
  });

  it("lists ONLY the session org's phases, sortOrder asc", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findMany.mockResolvedValue([
      phase("p1", "Onboarding", 0),
      phase("p2", "Ramping", 1),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.phases.map((p: { id: string }) => p.id)).toEqual(["p1", "p2"]);

    const call = mockPrisma.trackerPhase.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ orgId: "org-A" });
    expect(call.orderBy[0]).toEqual({ sortOrder: "asc" });
  });
});

describe("POST /api/org/tracker-phases · validation", () => {
  it.each([
    "",
    "?orgKind=other",
    "?orgKind=brand&orgKind=brand",
    "?orgKind=brand&orgKind=community",
  ])(
    "rejects a missing/invalid orgKind (%s) before auth or queries",
    async (query) => {
      const res = await POST(postReq({ label: "Active" }, query));
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.trackerPhase.findMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["missing label", {}],
    ["empty label", { label: "   " }],
    ["label over 40 chars", { label: "x".repeat(41) }],
  ])("rejects %s with 400", async (_name, body) => {
    stubOrg();
    const res = await POST(postReq(body));
    expect(res.status).toBe(400);
    expect(mockPrisma.trackerPhase.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid JSON body with 400", async () => {
    stubOrg();
    const res = await POST(postReq("{not json"));
    expect(res.status).toBe(400);
  });

  it("propagates the guard error and runs NO queries", async () => {
    stubOrgError(403);
    const res = await POST(postReq({ label: "Active" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.trackerPhase.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/tracker-phases · create rules", () => {
  it("creates with the SESSION orgId, trimmed label, insertion-order sortOrder", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findMany.mockResolvedValue([
      phase("p1", "Onboarding", 0),
      phase("p2", "Ramping", 3),
    ]);

    const res = await POST(postReq({ label: "  Scaling " }));
    expect(res.status).toBe(201);
    expect(mockRequireOrgSession).toHaveBeenCalledWith("BRAND");
    const body = await res.json();
    expect(body.phase.label).toBe("Scaling");

    const call = mockPrisma.trackerPhase.create.mock.calls[0][0];
    expect(call.data.orgId).toBe("org-A");
    expect(call.data.label).toBe("Scaling");
    // Insertion order: max existing sortOrder (3) + 1.
    expect(call.data.sortOrder).toBe(4);
  });

  it("creates in the explicit community tenant", async () => {
    stubOrg();
    const res = await POST(postReq({ label: "Active" }, "?orgKind=community"));
    expect(res.status).toBe(201);
    expect(mockRequireOrgSession).toHaveBeenCalledWith("COMMUNITY");
  });

  it("rejects a duplicate label CASE-INSENSITIVELY with 409", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findMany.mockResolvedValue([phase("p1", "Active", 0)]);

    const res = await POST(postReq({ label: "aCtIvE" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.trackerPhase.create).not.toHaveBeenCalled();
  });

  it("rejects the 21st phase with 400 (cap 20)", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => phase(`p${i}`, `Phase ${i}`, i)),
    );

    const res = await POST(postReq({ label: "One more" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.trackerPhase.create).not.toHaveBeenCalled();
  });

  it("accepts exactly 40 chars and a 20th phase (boundaries)", async () => {
    stubOrg();
    mockPrisma.trackerPhase.findMany.mockResolvedValue(
      Array.from({ length: 19 }, (_, i) => phase(`p${i}`, `Phase ${i}`, i)),
    );

    const res = await POST(postReq({ label: "y".repeat(40) }));
    expect(res.status).toBe(201);
  });

  it("maps a concurrent P2002 unique-constraint race to 409", async () => {
    stubOrg();
    const { Prisma } = await import("@prisma/client");
    mockPrisma.trackerPhase.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "x",
      }),
    );
    const res = await POST(postReq({ label: "Racy" }));
    expect(res.status).toBe(409);
  });
});
