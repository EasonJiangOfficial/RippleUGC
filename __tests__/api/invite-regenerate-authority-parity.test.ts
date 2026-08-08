/**
 * INVITE-CODE ROTATION AUTHORITY — the two lenses must admit the SAME seats.
 *
 * POST /api/brand/campaign/regenerate-code and
 * POST /api/community/invites/regenerate-code are the same operation on two
 * lenses: rotate the org's shareable invite code, invalidating every
 * outstanding /invite/{code} link. They used to disagree — the brand route was
 * `requireBrandOwner` (OWNER only), the community route `requireCommunityLeader`
 * (OWNER *or* MANAGER) — so the shared invite card had to carry a per-lens
 * branch for a control that is one feature.
 *
 * Resolved 2026-08 by the product owner: "only the team can generate an invite
 * link, not the student… community and brand should match". The BRAND route was
 * WIDENED to team level (`requireBrandManager`); the community route is
 * unchanged. This suite is what stops the two drifting apart again, and — more
 * importantly — what stops the widening from sliding past the team.
 *
 * Both routes run their REAL guards here (only `getServerSession` and prisma are
 * mocked), so this exercises `requireOrgSession`'s staff-seat allowlist and
 * `requireBrandManager`'s independent authority re-read for real.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  createId: vi.fn(() => "newcode12345"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));
vi.mock("@/lib/brand-invite-email", () => ({ sendBrandInviteEmail: vi.fn() }));
vi.mock("@/lib/notification-service", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/storage", () => ({ createSignedDownloadUrl: vi.fn() }));

import { POST as brandRegenerate } from "@/app/api/brand/campaign/regenerate-code/route";
import { POST as communityRegenerate } from "@/app/api/community/invites/regenerate-code/route";

const ORG_ID = "org-1";

interface Lens {
  name: "brand" | "community";
  /** `User.orgType` the org row carries for this lens. */
  orgType: "BRAND" | "COMMUNITY";
  post: () => Promise<Response>;
}

const LENSES: Lens[] = [
  {
    name: "brand",
    orgType: "BRAND",
    post: () =>
      brandRegenerate(
        new NextRequest("http://localhost/api/brand/campaign/regenerate-code", {
          method: "POST",
        }),
      ),
  },
  {
    name: "community",
    orgType: "COMMUNITY",
    post: () =>
      communityRegenerate(
        new NextRequest(
          "http://localhost/api/community/invites/regenerate-code",
          { method: "POST" },
        ),
        // The community route takes (req, ctx) but reads neither.
        {} as never,
      ),
  },
];

/** Seat the caller as the org ACCOUNT itself (the OWNER). */
function seatOwner(lens: Lens) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: ORG_ID, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: lens.orgType,
    brandName: "Acme",
    opportunitiesEnabled: true,
  });
}

/**
 * Seat the caller as a BrandTeamMember holding `role` on the org.
 *
 * `brandTeamMember.findMany` HONOURS the query's `where.role.in` allowlist —
 * `requireOrgSession` refuses staff-only seats IN THE QUERY, so a mock that
 * ignored the predicate would hand a VA an org session the database never
 * would, and this suite would be asserting against a fake rather than the
 * guard. (It is the same reason the mocked-prisma route tests can miss a real
 * query-shape defect.)
 */
function seatTeamMember(lens: Lens, role: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "staff-1", role: "CREATOR" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: lens.orgType,
    brandName: "Acme",
    opportunitiesEnabled: true,
  });
  mocks.prisma.brandTeamMember.findMany.mockImplementation(
    async (args: { where?: { role?: { in?: string[] } } }) => {
      const admitted = args?.where?.role?.in;
      if (admitted && !admitted.includes(role)) return [];
      return [{ brandId: ORG_ID, role, brand: { orgType: lens.orgType } }];
    },
  );
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ role });
}

/** Seat the caller as a MEMBER/student: no team seat anywhere. */
function seatStudent(lens: Lens) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "student-1", role: "CREATOR" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "CREATOR",
    orgType: lens.orgType,
    brandName: null,
    opportunitiesEnabled: false,
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    brandId: ORG_ID,
    userId: ORG_ID,
  });
  mocks.prisma.campaign.update.mockResolvedValue({
    id: "camp-1",
    inviteCode: "NEWCODE1",
  });
});

describe.each(LENSES)("$name invite-code rotation · the TEAM may rotate", (lens) => {
  it("an OWNER can rotate", async () => {
    seatOwner(lens);
    const res = await lens.post();
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("a MANAGER can rotate (the brand side was widened to match this)", async () => {
    seatTeamMember(lens, "MANAGER");
    const res = await lens.post();
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });
});

describe.each(LENSES)(
  "$name invite-code rotation · the widening stops at the team",
  (lens) => {
    it("a creator/student is refused — 'not the student'", async () => {
      seatStudent(lens);
      const res = await lens.post();
      expect(res.status).toBe(403);
      expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    });

    it.each(["EDITOR", "HEAD_EDITOR", "VA"])(
      "a staff-only %s seat is refused",
      async (staffRole) => {
        seatTeamMember(lens, staffRole);
        const res = await lens.post();
        expect(res.status).toBe(403);
        expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
      },
    );

    it("an unauthenticated caller is refused", async () => {
      mocks.getServerSession.mockResolvedValue(null);
      const res = await lens.post();
      expect(res.status).toBe(401);
      expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    });
  },
);

describe("the two rotation routes admit exactly the same seats", () => {
  /** Run one seat through BOTH lenses and report each status. */
  async function statuses(
    seat: (lens: Lens) => void,
  ): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const lens of LENSES) {
      vi.clearAllMocks();
      mocks.prisma.campaign.findFirst.mockResolvedValue({
        id: "camp-1",
        brandId: ORG_ID,
        userId: ORG_ID,
      });
      mocks.prisma.campaign.update.mockResolvedValue({
        id: "camp-1",
        inviteCode: "NEWCODE1",
      });
      mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
      mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
      seat(lens);
      out[lens.name] = (await lens.post()).status;
    }
    return out;
  }

  it.each([
    ["OWNER", seatOwner],
    ["MANAGER", (l: Lens) => seatTeamMember(l, "MANAGER")],
    ["EDITOR", (l: Lens) => seatTeamMember(l, "EDITOR")],
    ["VA", (l: Lens) => seatTeamMember(l, "VA")],
    ["student", seatStudent],
  ])("a %s gets the same answer from both lenses", async (_name, seat) => {
    const byLens = await statuses(seat as (lens: Lens) => void);
    expect(byLens.brand).toBe(byLens.community);
  });
});
