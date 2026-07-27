/**
 * Refresh tags — impersonation scope (VIEW-AS wave B / B5).
 *
 * GET /api/refresh/tags: RefreshTag is CREATOR-WIDE (userId-only, no campaign/org
 * linkage) → cannot be scoped to the claim org → DENY fail-closed (empty list)
 * under impersonation.
 * GET /api/refresh/tags/assignments: per-campaign → canonical campaign guard
 * (owning org === scopeOrgId, else 404).
 *
 * Self-access is byte-identical in both.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  impersonationCookiePresent: vi.fn(),
  listUserRefreshTags: vi.fn(),
  listCampaignTagAssignments: vi.fn(),
  requireAdmin: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
  impersonationCookiePresent: () => mocks.impersonationCookiePresent(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/refresh/tag-queries", () => ({
  listUserRefreshTags: (...a: unknown[]) => mocks.listUserRefreshTags(...a),
  listCampaignTagAssignments: (...a: unknown[]) => mocks.listCampaignTagAssignments(...a),
}));
// These routes are admin-only (FIX 5 — the user-side tag UI was removed;
// the family stays a server-side + admin capability). This suite exercises
// the impersonation-scoping behavior BEHIND that gate, so default every case
// to an authenticated admin — the gate itself is covered elsewhere.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => mocks.requireAdmin(...a),
}));

import { GET as GET_TAGS } from "@/app/api/refresh/tags/route";
import { GET as GET_ASSIGNMENTS } from "@/app/api/refresh/tags/assignments/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}
function selfSession() {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: MEMBER,
    scopeOrgId: null,
    impersonating: false,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default: an authenticated admin passes the route's requireAdmin() gate
  // (FIX 5) — this suite is about impersonation scoping BEHIND that gate.
  mocks.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
  // Default: no impersonation cookie present (a genuine self-session). The
  // stale-cookie test overrides this.
  mocks.impersonationCookiePresent.mockResolvedValue(false);
  mocks.listUserRefreshTags.mockResolvedValue([{ id: "t-1", name: "Secret", color: null, sortOrder: 0 }]);
  mocks.listCampaignTagAssignments.mockResolvedValue({ "pc-1": [{ id: "t-1", name: "Secret" }] });
});

describe("GET /api/refresh/tags — impersonation deny fail-closed", () => {
  it("returns an EMPTY tag list under impersonation (creator-wide tags cannot be org-scoped)", async () => {
    viewingAs(ORG_A);

    const res = await GET_TAGS();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tags).toEqual([]);
    // readOnly: true tells the client to hide the create/delete/refresh/assign
    // controls (they all 403 at the middleware) — P1-GATE2 F7.
    expect(body.readOnly).toBe(true);
    // M's private cross-org taxonomy is never even read.
    expect(mocks.listUserRefreshTags).not.toHaveBeenCalled();
  });

  it("self-session (not impersonating) is byte-identical: full tag list, NO readOnly flag", async () => {
    selfSession();

    const res = await GET_TAGS();
    const body = await res.json();
    expect(body.tags).toHaveLength(1);
    // The normal creator response must not carry the read-only flag (byte-identical).
    expect(body.readOnly).toBeUndefined();
    expect(mocks.listUserRefreshTags).toHaveBeenCalledWith(MEMBER);
  });

  // ── Cookie-presence parity with the middleware (codex FINAL F4) ───────────
  // The Edge middleware blocks EVERY mutation on cookie PRESENCE, not on a valid
  // claim. So an expired / invalid / ended-but-still-present rc_impersonate
  // cookie resolves here as NON-impersonating yet still 403s every tag write.
  // The GET must therefore signal read-only + no cross-org tags on cookie
  // presence, matching what the middleware actually blocks.
  it("stale cookie (present but invalid → impersonating:false): readOnly:true + empty tags, matching the middleware block", async () => {
    selfSession(); // resolver sees an INVALID cookie → impersonating: false
    mocks.impersonationCookiePresent.mockResolvedValue(true); // ...but it IS present

    const res = await GET_TAGS();
    expect(res.status).toBe(200);
    const body = await res.json();
    // Read-only signal fires on presence — the UI hides controls the middleware
    // would 403, closing the dead-end.
    expect(body.readOnly).toBe(true);
    expect(body.tags).toEqual([]);
    // No tags are read when the cookie is present, valid claim or not.
    expect(mocks.listUserRefreshTags).not.toHaveBeenCalled();
  });

  it("genuinely cookieless self-session does NOT read-only (presence, not paranoia)", async () => {
    selfSession();
    mocks.impersonationCookiePresent.mockResolvedValue(false);

    const res = await GET_TAGS();
    const body = await res.json();
    expect(body.readOnly).toBeUndefined();
    expect(body.tags).toHaveLength(1);
  });
});

describe("GET /api/refresh/tags/assignments — impersonation campaign guard", () => {
  function req() {
    return new NextRequest(
      `http://localhost/api/refresh/tags/assignments?campaignId=${CAMPAIGN_ID}`,
    );
  }
  function stubCampaign(brandId: string | null, masterCampaignId: string | null = null) {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      id: CAMPAIGN_ID,
      userId: MEMBER,
      brandId,
      masterCampaignId,
    });
  }

  it("404s a leader (org A) viewing M for a brand-B campaign — assignments never listed", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_B);

    const res = await GET_ASSIGNMENTS(req());
    expect(res.status).toBe(404);
    expect(mocks.listCampaignTagAssignments).not.toHaveBeenCalled();
  });

  it("200s for a branded campaign whose brand IS the bound org", async () => {
    viewingAs(ORG_A);
    stubCampaign(ORG_A);

    const res = await GET_ASSIGNMENTS(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.assignments).toBeDefined();
    expect(mocks.listCampaignTagAssignments).toHaveBeenCalledWith(MEMBER, CAMPAIGN_ID);
  });

  it("self-session is byte-identical: a brand-B campaign's assignments still list", async () => {
    selfSession();
    stubCampaign(ORG_B);

    const res = await GET_ASSIGNMENTS(req());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.findUnique).not.toHaveBeenCalled();
  });
});
