import { describe, it, expect, vi, beforeEach } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import {
  excludeSubjectEmail,
  reminderOrgKindFromType,
  resolveReminderTeam,
} from "@/lib/org/reminder-team";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("reminderOrgKindFromType", () => {
  it("maps COMMUNITY and everything else to the two org surfaces", () => {
    expect(reminderOrgKindFromType("COMMUNITY")).toBe("COMMUNITY");
    expect(reminderOrgKindFromType("BRAND")).toBe("BRAND");
    expect(reminderOrgKindFromType(null)).toBe("BRAND");
  });
});

describe("resolveReminderTeam", () => {
  it("includes the org owner and OWNER/MANAGER seats, not editors", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "org-1",
      email: "owner@x.com",
      name: "Pat",
      brandName: "Acme",
      orgType: "BRAND",
    });
    prismaMock.brandTeamMember.findMany.mockResolvedValue([
      { userId: "mgr-1", user: { email: "sam@x.com", name: "Sam" } },
    ]);

    const team = await resolveReminderTeam(prismaMock as never, "org-1");
    expect(prismaMock.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "org-1", role: { in: ["OWNER", "MANAGER"] } },
      }),
    );
    expect(team.orgKind).toBe("BRAND");
    expect(team.orgName).toBe("Acme");
    expect(team.members.map((m) => m.email)).toEqual(["owner@x.com", "sam@x.com"]);
  });

  it("marks a community org so the email links the community surface", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "org-2",
      email: "lead@x.com",
      name: "Lee",
      brandName: "Cohort",
      orgType: "COMMUNITY",
    });
    prismaMock.brandTeamMember.findMany.mockResolvedValue([]);
    const team = await resolveReminderTeam(prismaMock as never, "org-2");
    expect(team.orgKind).toBe("COMMUNITY");
  });

  it("dedupes the owner when they also have a team row", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "org-1",
      email: "Owner@X.com",
      name: "Pat",
      brandName: "Acme",
      orgType: "BRAND",
    });
    prismaMock.brandTeamMember.findMany.mockResolvedValue([
      { userId: "org-1", user: { email: "owner@x.com", name: "Pat" } },
    ]);
    const team = await resolveReminderTeam(prismaMock as never, "org-1");
    expect(team.members).toHaveLength(1);
    expect(team.members[0].norm).toBe("owner@x.com");
  });

  it("can drop a named user id (unused by the sweep cache; kept for callers)", async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: "org-1",
      email: "owner@x.com",
      name: "Pat",
      brandName: "Acme",
      orgType: "BRAND",
    });
    prismaMock.brandTeamMember.findMany.mockResolvedValue([
      { userId: "creator-1", user: { email: "mia@x.com", name: "Mia" } },
    ]);
    const team = await resolveReminderTeam(prismaMock as never, "org-1", ["creator-1"]);
    expect(team.members.map((m) => m.email)).toEqual(["owner@x.com"]);
  });
});

describe("excludeSubjectEmail", () => {
  const members = [
    { userId: "o", email: "owner@x.com", norm: "owner@x.com", name: "Pat" },
    { userId: "c", email: "Mia@X.com", norm: "mia@x.com", name: "Mia" },
  ];

  it("drops the subject creator even when casing differs", () => {
    expect(excludeSubjectEmail(members, "mia@x.com").map((m) => m.userId)).toEqual(["o"]);
  });

  it("keeps everyone when the creator has no email", () => {
    expect(excludeSubjectEmail(members, null)).toHaveLength(2);
  });
});
