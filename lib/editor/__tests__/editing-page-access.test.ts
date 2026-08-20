/**
 * WHO SEES `/editing`. The whole point of this module is that it is WIDER than
 * `canSeeAutoEditingUi` without becoming "everyone", so these pin both edges.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const campaignFindMany = vi.hoisted(() => vi.fn());
const assignmentFindFirst = vi.hoisted(() => vi.fn());
const teamFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findMany: (...a: unknown[]) => campaignFindMany(...a) },
    editorAssignment: { findFirst: (...a: unknown[]) => assignmentFindFirst(...a) },
    brandTeamMember: { findMany: (...a: unknown[]) => teamFindMany(...a) },
  },
}));

import { resolveEditingPageAccess } from "@/lib/editor/editing-page-access";

beforeEach(() => {
  vi.clearAllMocks();
  campaignFindMany.mockResolvedValue([]);
  assignmentFindFirst.mockResolvedValue(null);
  teamFindMany.mockResolvedValue([]);
});

describe("resolveEditingPageAccess", () => {
  it("opens the page for a creator in an org that employs an editor, unassigned", async () => {
    campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
    teamFindMany.mockResolvedValue([{ brand: { id: "b1", name: "Acme" } }]);
    const access = await resolveEditingPageAccess("c1");
    expect(access).toMatchObject({
      visible: true,
      orgHasEditors: true,
      hasAssignedEditor: false,
      orgs: [{ id: "b1", name: "Acme" }],
    });
  });

  it("only counts EDITOR and HEAD_EDITOR seats", async () => {
    campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
    await resolveEditingPageAccess("c1");
    expect(teamFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          role: { in: ["EDITOR", "HEAD_EDITOR"] },
        }),
      }),
    );
  });

  it("closes the page for an org with no editors at all", async () => {
    campaignFindMany.mockResolvedValue([{ brandId: "b1" }]);
    teamFindMany.mockResolvedValue([]);
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
  });

  it("closes the page for a creator in no org", async () => {
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
  });

  it("never treats a dual-account org's OWN program campaign as an org it belongs to", async () => {
    // `userId === brandId` is the org-root row (lib/campaigns/creator-scope.ts).
    campaignFindMany.mockResolvedValue([{ brandId: "c1" }]);
    expect((await resolveEditingPageAccess("c1")).visible).toBe(false);
    expect(teamFindMany).not.toHaveBeenCalled();
  });

  it("an assigned editor keeps the page even if the seat list reads empty", async () => {
    assignmentFindFirst.mockResolvedValue({ editor: { name: " Sam " } });
    const access = await resolveEditingPageAccess("c1");
    expect(access.visible).toBe(true);
    expect(access.editorName).toBe("Sam");
  });
});
