/**
 * GET /api/posts/[id]/comments — impersonation cross-tenant scope (VIEW-AS wave
 * A / A3). This thread exposes AUTHOR EMAILS, so a leader "viewing as" M must
 * never read comments on a post whose campaign is owned by ANOTHER brand M
 * belongs to. Admit iff the post's campaign is owned by the bound org; a post
 * with no campaign is denied (fail-closed). 404 hides existence.
 *
 * Non-impersonated self-access is byte-identical. Real scopeControlledCampaignIds
 * runs against mocked Prisma. SIM-VS-LIVE: filter logic only.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    scheduledPost: { findUnique: vi.fn() },
    brandTeamMember: { findFirst: vi.fn() },
    campaign: { findMany: vi.fn() },
    postComment: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn() }));

import { GET } from "@/app/api/posts/[id]/comments/route";

const MEMBER = "member-M";
const ORG_A = "brand-A";
const ORG_B = "brand-B";
const FOREIGN_EMAIL = "brand-b-owner@example.com";

function ctx() {
  return { params: Promise.resolve({ id: "post-1" }) };
}
function req() {
  return new NextRequest("http://localhost/api/posts/post-1/comments");
}

/** A post owned by M, attached to `campaignId` (brand `brandId`). */
function stubPost(campaignId: string | null, brandId: string | null) {
  mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
    userId: MEMBER,
    campaignId,
    campaign: campaignId ? { brandId } : null,
  });
}

const TENANT: Record<string, { id: string; userId: string; brandId: string | null; masterCampaignId: string | null }> = {
  campA: { id: "campA", userId: MEMBER, brandId: ORG_A, masterCampaignId: null },
  campB: { id: "campB", userId: MEMBER, brandId: ORG_B, masterCampaignId: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { where?: { id?: { in?: string[] } } }) =>
      Promise.resolve(
        (args?.where?.id?.in ?? []).map((id) => TENANT[id]).filter(Boolean),
      ),
  );
  mocks.prisma.postComment.findMany.mockResolvedValue([
    {
      id: "cmt-1",
      body: "hey",
      author: { id: "u-9", name: "Brand B Owner", email: FOREIGN_EMAIL, image: null },
    },
  ]);
});

function viewingAs(scopeOrgId: string) {
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId,
    impersonating: true,
    error: null,
  });
}

describe("GET /api/posts/[id]/comments — impersonation email scope", () => {
  it("404s (no comments, NO author email) for a foreign-org post even though M owns it", async () => {
    viewingAs(ORG_A);
    stubPost("campB", ORG_B); // M's post in brand B — foreign to the bound org A

    const res = await GET(req(), ctx());
    expect(res.status).toBe(404);
    const serialized = JSON.stringify(await res.json());
    expect(serialized).not.toContain(FOREIGN_EMAIL);
    // The email-bearing read never ran.
    expect(mocks.prisma.postComment.findMany).not.toHaveBeenCalled();
  });

  it("404s a post with NO campaign linkage under impersonation (fail-closed)", async () => {
    viewingAs(ORG_A);
    stubPost(null, null);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(404);
    expect(mocks.prisma.postComment.findMany).not.toHaveBeenCalled();
  });

  it("returns the thread (with author emails) for a post owned by the BOUND org", async () => {
    viewingAs(ORG_A);
    stubPost("campA", ORG_A);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body[0].author.email).toBe(FOREIGN_EMAIL);
  });

  it("self-session (not impersonating) is byte-identical: the foreign-brand post's thread still returns", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubPost("campB", ORG_B);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    // No scope resolver ran off-impersonation.
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
  });
});
