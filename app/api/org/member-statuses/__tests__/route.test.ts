/**
 * Tests for GET/POST /api/org/member-statuses (org-custom member statuses).
 *
 * Contract:
 *  - both handlers propagate the requireOrgSession error (401/403) and run NO
 *    queries;
 *  - GET lists ONLY the session org's definitions, sortOrder asc;
 *  - POST validates label (trimmed, 1–40) and color (#RRGGBB) → 400;
 *  - duplicate labels per org are rejected CASE-INSENSITIVELY → 409;
 *  - at most 20 definitions per org → 400 at the cap;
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
  memberStatusDefinition: {
    findMany: vi.fn(),
    create: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET, POST } from "@/app/api/org/member-statuses/route";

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
  return new NextRequest(`http://localhost/api/org/member-statuses${query}`);
}

function postReq(body: unknown, query = "?orgKind=brand"): NextRequest {
  return new NextRequest(`http://localhost/api/org/member-statuses${query}`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function def(id: string, label: string, sortOrder: number, color = "#112233") {
  return { id, label, color, sortOrder };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.memberStatusDefinition.findMany.mockResolvedValue([]);
  mockPrisma.memberStatusDefinition.create.mockImplementation(
    (args: { data: Record<string, unknown> }) =>
      Promise.resolve({
        id: "new-status",
        label: args.data.label,
        color: args.data.color,
        sortOrder: args.data.sortOrder,
      }),
  );
});

describe("GET /api/org/member-statuses", () => {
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
      expect(mockPrisma.memberStatusDefinition.findMany).not.toHaveBeenCalled();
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
    expect(mockPrisma.memberStatusDefinition.findMany).not.toHaveBeenCalled();
  });

  it("lists ONLY the session org's definitions, sortOrder asc", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findMany.mockResolvedValue([
      def("s1", "Onboarding", 0),
      def("s2", "Active", 1),
    ]);

    const res = await GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.statuses.map((s: { id: string }) => s.id)).toEqual([
      "s1",
      "s2",
    ]);

    const call = mockPrisma.memberStatusDefinition.findMany.mock.calls[0][0];
    // Tenancy: scoped to the SESSION org — no client-supplied orgId exists.
    expect(call.where).toEqual({ orgId: "org-A" });
    expect(call.orderBy[0]).toEqual({ sortOrder: "asc" });
  });
});

describe("POST /api/org/member-statuses · validation", () => {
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
      const res = await POST(
        postReq({ label: "Active", color: "#112233" }, query),
      );
      expect(res.status).toBe(400);
      expect(mockRequireOrgSession).not.toHaveBeenCalled();
      expect(mockPrisma.memberStatusDefinition.findMany).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["missing label", { color: "#112233" }],
    ["empty label", { label: "   ", color: "#112233" }],
    ["label over 40 chars", { label: "x".repeat(41), color: "#112233" }],
    ["missing color", { label: "Active" }],
    ["bad color (no hash)", { label: "Active", color: "112233" }],
    ["bad color (3 digits)", { label: "Active", color: "#123" }],
    ["bad color (non-hex)", { label: "Active", color: "#11223G" }],
  ])("rejects %s with 400", async (_name, body) => {
    stubOrg();
    const res = await POST(postReq(body));
    expect(res.status).toBe(400);
    expect(mockPrisma.memberStatusDefinition.create).not.toHaveBeenCalled();
  });

  it("rejects an invalid JSON body with 400", async () => {
    stubOrg();
    const res = await POST(postReq("{not json"));
    expect(res.status).toBe(400);
  });

  it("propagates the guard error and runs NO queries", async () => {
    stubOrgError(403);
    const res = await POST(postReq({ label: "Active", color: "#112233" }));
    expect(res.status).toBe(403);
    expect(mockPrisma.memberStatusDefinition.findMany).not.toHaveBeenCalled();
  });
});

describe("POST /api/org/member-statuses · create rules", () => {
  it("creates with the SESSION orgId, trimmed label, insertion-order sortOrder", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findMany.mockResolvedValue([
      def("s1", "Onboarding", 0),
      def("s2", "Active", 3),
    ]);

    const res = await POST(postReq({ label: "  Paused ", color: "#AbCdEf" }));
    expect(res.status).toBe(201);
    expect(mockRequireOrgSession).toHaveBeenCalledWith("BRAND");
    const body = await res.json();
    expect(body.status.label).toBe("Paused");

    const call = mockPrisma.memberStatusDefinition.create.mock.calls[0][0];
    expect(call.data.orgId).toBe("org-A");
    expect(call.data.label).toBe("Paused");
    expect(call.data.color).toBe("#AbCdEf");
    // Insertion order: max existing sortOrder (3) + 1.
    expect(call.data.sortOrder).toBe(4);
  });

  it("creates in the explicit community tenant", async () => {
    stubOrg();
    const res = await POST(
      postReq({ label: "Active", color: "#112233" }, "?orgKind=community"),
    );
    expect(res.status).toBe(201);
    expect(mockRequireOrgSession).toHaveBeenCalledWith("COMMUNITY");
  });

  it("rejects a duplicate label CASE-INSENSITIVELY with 409", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findMany.mockResolvedValue([
      def("s1", "Active", 0),
    ]);

    const res = await POST(postReq({ label: "aCtIvE", color: "#112233" }));
    expect(res.status).toBe(409);
    expect(mockPrisma.memberStatusDefinition.create).not.toHaveBeenCalled();
  });

  it("rejects the 21st definition with 400 (cap 20)", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => def(`s${i}`, `Status ${i}`, i)),
    );

    const res = await POST(postReq({ label: "One more", color: "#112233" }));
    expect(res.status).toBe(400);
    expect(mockPrisma.memberStatusDefinition.create).not.toHaveBeenCalled();
  });

  it("accepts exactly 40 chars and a 20th definition (boundaries)", async () => {
    stubOrg();
    mockPrisma.memberStatusDefinition.findMany.mockResolvedValue(
      Array.from({ length: 19 }, (_, i) => def(`s${i}`, `Status ${i}`, i)),
    );

    const res = await POST(
      postReq({ label: "y".repeat(40), color: "#112233" }),
    );
    expect(res.status).toBe(201);
  });
});
