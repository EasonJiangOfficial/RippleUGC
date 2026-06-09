/**
 * Tests for lib/team/manage.ts — shared brand/community staff management.
 *
 * Focus: list shape (synthetic owner row first), role change with ownership
 * transfer, and removal — including the cross-org IDOR guard (a membership id
 * from ANOTHER org must read as not-found) and the self-removal block.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    brandTeamMember: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  listTeam,
  changeTeamRole,
  removeTeamMember,
} from "@/lib/team/manage";

const ORG_ID = "org-1";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("listTeam", () => {
  it("returns the synthetic owner row first, then memberships", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: ORG_ID,
      name: "Acme",
      email: "acme@example.com",
      image: null,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      {
        id: "m-1",
        userId: "u-1",
        role: "MANAGER",
        user: { id: "u-1", name: "Coach", email: "coach@example.com", image: null },
      },
    ]);

    const team = await listTeam(ORG_ID);

    expect(team).toHaveLength(2);
    expect(team[0]).toMatchObject({
      id: ORG_ID,
      role: "OWNER",
      isOwner: true,
      email: "acme@example.com",
    });
    expect(team[1]).toMatchObject({
      id: "m-1",
      userId: "u-1",
      role: "MANAGER",
      isOwner: false,
    });
  });

  it("omits the owner row when the org user is missing", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(null);
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    expect(await listTeam(ORG_ID)).toEqual([]);
  });
});

describe("changeTeamRole", () => {
  it("404s a membership id that belongs to ANOTHER org (IDOR guard)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: "other-org",
    });

    const result = await changeTeamRole(ORG_ID, "m-foreign", "MANAGER");
    expect(result).toEqual({ status: "not-found" });
    expect(mocks.prisma.brandTeamMember.update).not.toHaveBeenCalled();
  });

  it("404s a missing membership id", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue(null);

    expect(await changeTeamRole(ORG_ID, "m-x", "OWNER")).toEqual({
      status: "not-found",
    });
  });

  it("promoting to OWNER demotes the current membership-row owner", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
    });
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({ id: "m-old-owner" });
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-2",
      userId: "u-2",
      role: "OWNER",
      user: { name: "New Owner", email: "n@example.com", image: null },
    });

    const result = await changeTeamRole(ORG_ID, "m-2", "OWNER");

    expect(result.status).toBe("updated");
    // First update demotes the previous owner, second promotes the target.
    expect(mocks.prisma.brandTeamMember.update).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { id: "m-old-owner" },
        data: { role: "MANAGER" },
      }),
    );
    expect(mocks.prisma.brandTeamMember.update).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: { id: "m-2" }, data: { role: "OWNER" } }),
    );
  });

  it("demoting to MANAGER never touches other rows", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
    });
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-2",
      userId: "u-2",
      role: "MANAGER",
      user: { name: "Coach", email: "c@example.com", image: null },
    });

    const result = await changeTeamRole(ORG_ID, "m-2", "MANAGER");

    expect(result.status).toBe("updated");
    expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
    expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledTimes(1);
  });
});

describe("removeTeamMember", () => {
  it("404s a membership of another org (IDOR guard)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: "other-org",
      userId: "u-1",
    });

    expect(await removeTeamMember(ORG_ID, "m-1", "acting")).toEqual({
      status: "not-found",
    });
    expect(mocks.prisma.brandTeamMember.delete).not.toHaveBeenCalled();
  });

  it("blocks removing yourself", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "acting",
    });

    expect(await removeTeamMember(ORG_ID, "m-1", "acting")).toEqual({
      status: "self",
    });
    expect(mocks.prisma.brandTeamMember.delete).not.toHaveBeenCalled();
  });

  it("deletes the membership row on success", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "u-2",
    });
    mocks.prisma.brandTeamMember.delete.mockResolvedValue({});

    expect(await removeTeamMember(ORG_ID, "m-1", "acting")).toEqual({
      status: "removed",
    });
    expect(mocks.prisma.brandTeamMember.delete).toHaveBeenCalledWith({
      where: { id: "m-1" },
    });
  });
});
