/**
 * End-to-end cover for the COMMUNITY info route: the real route file + the real
 * shared handler (lib/org/member-ops-http.ts) behind it, with only prisma and
 * the leader guard mocked. The lens-agnostic behaviour is also pinned directly
 * on the shared module (lib/org/__tests__/member-ops-http.test.ts) and the
 * brand twin's delegation in app/api/__tests__/member-ops-lens-parity.test.ts;
 * this file stays as the wired-up proof that the community lens still works
 * through the extracted module, not just in isolation.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mockRequireLeader = vi.fn();
const mockMembershipFindUnique = vi.fn();
const mockMembershipUpdate = vi.fn();
const mockUserFindUnique = vi.fn();
const mockResolveUrl = vi.fn();

vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireLeader(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandMembership: {
      findUnique: (a: unknown) => mockMembershipFindUnique(a),
      update: (a: unknown) => mockMembershipUpdate(a),
    },
    user: { findUnique: (a: unknown) => mockUserFindUnique(a) },
  },
}));
vi.mock("@/lib/community/creator-info", () => ({
  resolveMemberPortfolioUrl: (a: unknown) => mockResolveUrl(a),
}));

import { GET, PATCH } from "@/app/api/community/creators/[id]/info/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const patchReq = (body: unknown) =>
  new NextRequest("https://app/x", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireLeader.mockResolvedValue({ communityId: "comm1", error: null });
  mockMembershipFindUnique.mockResolvedValue({
    id: "m1",
    phone: "555",
    meetingDayOfWeek: 3,
    meetingTime: "14:00",
    portfolioUrl: null,
    discordDigestEnabled: false,
  });
  mockUserFindUnique.mockResolvedValue({ email: "member@x.com" });
  mockResolveUrl.mockResolvedValue("https://jane.rippleugc.com");
  mockMembershipUpdate.mockResolvedValue({});
});

describe("info route — auth gate", () => {
  it("GET returns the leader auth error without touching the db", async () => {
    mockRequireLeader.mockResolvedValue({
      error: NextResponse.json({ error: "Community access required" }, { status: 403 }),
    });
    const res = await GET(new NextRequest("https://app/x"), params("u1"));
    expect(res.status).toBe(403);
    expect(mockMembershipFindUnique).not.toHaveBeenCalled();
  });

  it("PATCH returns the leader auth error without writing", async () => {
    mockRequireLeader.mockResolvedValue({
      error: NextResponse.json({ error: "Community access required" }, { status: 403 }),
    });
    const res = await PATCH(patchReq({ phone: "1" }), params("u1"));
    expect(res.status).toBe(403);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("404s a non-member (no existence leak), no update", async () => {
    mockMembershipFindUnique.mockResolvedValue(null);
    expect((await GET(new NextRequest("https://app/x"), params("u1"))).status).toBe(404);
    expect((await PATCH(patchReq({ phone: "1" }), params("u1"))).status).toBe(404);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });
});

describe("GET /info", () => {
  it("returns stored info + email + the auto-resolved suggested portfolio url", async () => {
    const res = await GET(new NextRequest("https://app/x"), params("u1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      info: {
        phone: "555",
        meetingDayOfWeek: 3,
        meetingTime: "14:00",
        portfolioUrl: null,
        // A membership row that predates the column reads null and the GET
        // carries null — the tracker's Notes dropdown renders that as "—"
        // rather than crashing on an absent key.
        personalBrand: null,
      },
      email: "member@x.com",
      suggestedPortfolioUrl: "https://jane.rippleugc.com",
    });
    expect(mockResolveUrl).toHaveBeenCalledWith({ id: "u1", email: "member@x.com" });
  });

  // Round 2: the digest relocation (AlertsDigestCreatorList) made
  // discordDigestEnabled / discord{connected,channelMapped} dead payload on
  // this GET — no remaining consumer reads them. Pruned; regression guard so
  // they don't silently creep back in via a shared select/response shape.
  it("no longer returns the pruned discordDigestEnabled / discord fields", async () => {
    const res = await GET(new NextRequest("https://app/x"), params("u1"));
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty("discord");
    expect(body.info).not.toHaveProperty("discordDigestEnabled");
  });
});

describe("PATCH /info — validation + partial update", () => {
  it("saves a full payload, storing meetingTime as the literal wall-clock string", async () => {
    const res = await PATCH(
      patchReq({ phone: "999", meetingDayOfWeek: 2, meetingTime: "09:30", portfolioUrl: "https://x.com" }),
      params("u1"),
    );
    expect(res.status).toBe(200);
    expect(mockMembershipUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: "comm1", creatorId: "u1" } },
        data: {
          phone: "999",
          meetingDayOfWeek: 2,
          meetingTime: "09:30",
          portfolioUrl: "https://x.com",
        },
      }),
    );
  });

  it("only updates fields present in the body (true partial PATCH)", async () => {
    await PATCH(patchReq({ phone: "111" }), params("u1"));
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({ phone: "111" });
  });

  it("maps an empty string to null (clearing a field)", async () => {
    await PATCH(patchReq({ phone: "", portfolioUrl: "" }), params("u1"));
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      phone: null,
      portfolioUrl: null,
    });
  });

  it("400s an invalid meeting time", async () => {
    expect((await PATCH(patchReq({ meetingTime: "25:99" }), params("u1"))).status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("400s a day-of-week outside 0..6 and a bad url", async () => {
    expect((await PATCH(patchReq({ meetingDayOfWeek: 7 }), params("u1"))).status).toBe(400);
    expect((await PATCH(patchReq({ portfolioUrl: "not-a-url" }), params("u1"))).status).toBe(400);
  });

  it("accepts null day-of-week without coercing it to 0", async () => {
    await PATCH(patchReq({ meetingDayOfWeek: null }), params("u1"));
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({ meetingDayOfWeek: null });
  });
});

describe("PATCH /info — portfolioUrl scheme hardening (httpUrlSchema)", () => {
  // This column is rendered elsewhere as a plain href (or could be) — a bare
  // z.string().url() would let a javascript:/data: URL land in the SAME
  // BrandMembership.portfolioUrl column that other surfaces treat as
  // http(s)-only hardened. Regression guard for that gap.

  it("400s and does NOT write a javascript: URL", async () => {
    const res = await PATCH(patchReq({ portfolioUrl: "javascript:alert(1)" }), params("u1"));
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("400s and does NOT write a data: URL", async () => {
    const res = await PATCH(
      patchReq({ portfolioUrl: "data:text/html,<script>alert(1)</script>" }),
      params("u1"),
    );
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("400s and does NOT write an ftp: URL", async () => {
    const res = await PATCH(patchReq({ portfolioUrl: "ftp://example.com/file" }), params("u1"));
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("400s a schemeless URL (httpUrlSchema requires an explicit http(s) scheme)", async () => {
    const res = await PATCH(patchReq({ portfolioUrl: "example.com" }), params("u1"));
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("400s a URL over httpUrlSchema's 512-char cap", async () => {
    const oversized = `https://example.com/${"a".repeat(600)}`;
    const res = await PATCH(patchReq({ portfolioUrl: oversized }), params("u1"));
    expect(res.status).toBe(400);
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("accepts and writes a valid https URL verbatim", async () => {
    const res = await PATCH(
      patchReq({ portfolioUrl: "https://valid.example/x" }),
      params("u1"),
    );
    expect(res.status).toBe(200);
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      portfolioUrl: "https://valid.example/x",
    });
  });
});

describe("PATCH /info — personalBrand (free text: bounded + cleaned)", () => {
  it("saves a personal brand", async () => {
    const res = await PATCH(
      patchReq({ personalBrand: "Wander & Co." }),
      params("u1"),
    );
    expect(res.status).toBe(200);
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      personalBrand: "Wander & Co.",
    });
  });

  it("maps an empty string to null (clearing the field)", async () => {
    await PATCH(patchReq({ personalBrand: "" }), params("u1"));
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      personalBrand: null,
    });
  });

  it("400s over-long input and does NOT write a truncated value", async () => {
    const res = await PATCH(
      patchReq({ personalBrand: "b".repeat(201) }),
      params("u1"),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Personal brand must be 200 characters or fewer",
    });
    expect(mockMembershipUpdate).not.toHaveBeenCalled();
  });

  it("accepts input exactly at the 200-character boundary", async () => {
    const res = await PATCH(
      patchReq({ personalBrand: "b".repeat(200) }),
      params("u1"),
    );
    expect(res.status).toBe(200);
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      personalBrand: "b".repeat(200),
    });
  });

  it("strips control characters and collapses the whitespace they leave", async () => {
    await PATCH(
      patchReq({ personalBrand: "  Acme\n\tStudios\u0000  " }),
      params("u1"),
    );
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      personalBrand: "Acme Studios",
    });
  });

  it("strips the INVISIBLE bidi marks that would reorder the rendered text", async () => {
    // U+202E (RIGHT-TO-LEFT OVERRIDE) renders the text after it in reverse, so
    // a stored value could otherwise display as something other than itself in
    // the leader's roster. Zero-width characters go the same way.
    await PATCH(
      patchReq({ personalBrand: `Acme\u202E\u200Bgpj.exe` }),
      params("u1"),
    );
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      personalBrand: "Acme gpj.exe",
    });
  });

  it("counts length AFTER cleaning, so padding cannot be used to force a 400", async () => {
    await PATCH(
      patchReq({ personalBrand: `${"b".repeat(200)}\u200B\u200B` }),
      params("u1"),
    );
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({
      personalBrand: "b".repeat(200),
    });
  });

  it("is a true partial PATCH: omitting it leaves the column untouched", async () => {
    await PATCH(patchReq({ phone: "111" }), params("u1"));
    expect(mockMembershipUpdate.mock.calls[0][0].data).toEqual({ phone: "111" });
    expect(mockMembershipUpdate.mock.calls[0][0].data).not.toHaveProperty(
      "personalBrand",
    );
  });

  it("returns a stored personal brand on the GET", async () => {
    mockMembershipFindUnique.mockResolvedValue({
      id: "m1",
      phone: null,
      meetingDayOfWeek: null,
      meetingTime: null,
      portfolioUrl: null,
      personalBrand: "Wander & Co.",
    });
    const body = (await (
      await GET(new NextRequest("https://app/x"), params("u1"))
    ).json()) as { info: { personalBrand: string | null } };
    expect(body.info.personalBrand).toBe("Wander & Co.");
  });
});
