/**
 * Tests for lib/team/manage.ts — shared brand/community staff management.
 *
 * Focus: list shape (synthetic owner row first), role change with ownership
 * transfer, and removal — including the cross-org IDOR guard (a membership id
 * from ANOTHER org must read as not-found) and the self-removal block.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const prisma: any = {
    user: { findUnique: vi.fn() },
    brandTeamMember: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    // DE1: removeTeamMember now wraps the seat delete + editor-task detach in ONE
    // transaction. These are the boundaries detachEditorFromOrg (via
    // lockEditPostRow) touches — defaults make it a no-op (no CLAIMED tasks) so
    // the pre-existing non-editor removal tests are unchanged.
    editTask: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    // closeAndSummarizeSessionBreaks (via detach) closes the open break AND
    // re-reads this session's CLOSED breaks — both surfaces are needed.
    editBreak: {
      updateMany: vi.fn(async () => ({ count: 0 })),
      findMany: vi.fn(async () => []),
    },
    scheduledPost: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    $queryRaw: vi.fn(async () => []),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    $transaction: vi.fn(async (fn: (tx: any) => unknown) => fn(prisma)),
  };
  return { prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import {
  listTeam,
  changeTeamRole,
  removeTeamMember,
  setTeamMemberAlertEmailPref,
  defaultEmailOnCreatorAlertsForRole,
} from "@/lib/team/manage";

const ORG_ID = "org-1";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("defaultEmailOnCreatorAlertsForRole", () => {
  it("defaults EDITOR off and other staff roles on", () => {
    expect(defaultEmailOnCreatorAlertsForRole("EDITOR")).toBe(false);
    expect(defaultEmailOnCreatorAlertsForRole("HEAD_EDITOR")).toBe(false);
    expect(defaultEmailOnCreatorAlertsForRole("MANAGER")).toBe(true);
    expect(defaultEmailOnCreatorAlertsForRole("VA")).toBe(true);
  });
});

describe("listTeam", () => {
  it("returns the synthetic owner row first, then memberships", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: ORG_ID,
      name: "Acme",
      email: "acme@example.com",
      image: null,
      emailOnCreatorAlerts: true,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      {
        id: "m-1",
        userId: "u-1",
        role: "MANAGER",
        emailOnCreatorAlerts: false,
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

  it("carries each row's creator-alert toggle (owner = User flag, member = membership flag)", async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: ORG_ID,
      name: "Acme",
      email: "acme@example.com",
      image: null,
      emailOnCreatorAlerts: false,
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      {
        id: "m-1",
        userId: "u-1",
        role: "MANAGER",
        emailOnCreatorAlerts: true,
        user: { id: "u-1", name: "Coach", email: "coach@example.com", image: null },
      },
    ]);

    const team = await listTeam(ORG_ID);

    expect(team[0].emailOnCreatorAlerts).toBe(false);
    expect(team[1].emailOnCreatorAlerts).toBe(true);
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

  it("disables creator-alert emails when assigned EDITOR", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({ brandId: ORG_ID });
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-2",
      userId: "u-2",
      role: "EDITOR",
      user: { name: "Staff", email: "s@example.com", image: null },
    });

    await changeTeamRole(ORG_ID, "m-2", "EDITOR");

    expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { role: "EDITOR", emailOnCreatorAlerts: false },
      }),
    );
  });

  it.each(["EDITOR", "VA"] as const)(
    "assigns %s as a PLAIN staff update — never runs the OWNER-demote lookup",
    async (role) => {
      mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
        brandId: ORG_ID,
      });
      mocks.prisma.brandTeamMember.update.mockResolvedValue({
        id: "m-2",
        userId: "u-2",
        role,
        user: { name: "Staff", email: "s@example.com", image: null },
      });

      const result = await changeTeamRole(ORG_ID, "m-2", role);

      expect(result.status).toBe("updated");
      if (result.status === "updated") expect(result.member.role).toBe(role);
      // Only the OWNER branch queries the current owner — EDITOR/VA must not.
      expect(mocks.prisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
      expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledTimes(1);
      expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "m-2" },
          data:
            role === "EDITOR"
              ? { role, emailOnCreatorAlerts: false }
              : { role },
        }),
      );
    },
  );

  // ── DE1: changing an EDITOR seat to a NON-editor role detaches pool tasks ────
  // A role change away from EDITOR/HEAD_EDITOR is a departure from the editor
  // pool exactly like a removal — the same reset/reopen/break-close must run,
  // atomically with the role write.
  it.each([
    ["EDITOR", "MANAGER"],
    ["HEAD_EDITOR", "VA"],
  ] as const)(
    "changing %s → %s (non-editor) detaches the departed editor's CLAIMED task",
    async (fromRole, toRole) => {
      mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
        brandId: ORG_ID,
        userId: "editor-gone",
        role: fromRole,
      });
      mocks.prisma.brandTeamMember.update.mockResolvedValue({
        id: "m-ed",
        userId: "editor-gone",
        role: toRole,
        user: { name: "Staff", email: "s@example.com", image: null },
      });
      // The departed editor holds ONE CLAIMED task with an OPEN break in this org.
      mocks.prisma.editTask.findMany.mockResolvedValue([
        { id: "et-1", scheduledPostId: "sp-1" },
      ]);
      mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
        id: "sp-1",
        editorState: "IN_PROGRESS",
        creativePhase: "EDITING",
        editStartedAt: new Date("2026-07-01T00:00:00.000Z"),
        editDoneAt: null,
        editNetMs: 42_000,
        editBreakCount: 1,
        editRevisionCount: 2,
        editedByUserId: "editor-gone",
      });
      mocks.prisma.editBreak.updateMany.mockResolvedValue({ count: 1 });
      // One CLOSED in-session break (started at/after editStartedAt) — folded
      // into editBreakCount so the departed editor's break is counted once.
      mocks.prisma.editBreak.findMany.mockResolvedValue([
        {
          startedAt: new Date("2026-07-01T00:05:00.000Z"),
          endedAt: new Date("2026-07-01T00:10:00.000Z"),
        },
      ]);
      mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
      mocks.prisma.editTask.updateMany.mockResolvedValue({ count: 1 });

      const result = await changeTeamRole(ORG_ID, "m-ed", toRole);

      expect(result.status).toBe("updated");
      if (result.status === "updated") expect(result.member.role).toBe(toRole);
      // Role write + detach ran inside ONE transaction.
      expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
      // Only THIS editor's CLAIMED tasks in THIS org are detached.
      expect(mocks.prisma.editTask.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            editorUserId: "editor-gone",
            brandId: ORG_ID,
            status: "CLAIMED",
          },
        }),
      );
      // Task reopened AVAILABLE, editor detached, revision note preserved.
      const reopen = mocks.prisma.editTask.updateMany.mock.calls[0]![0];
      expect(reopen.data).toEqual({
        status: "AVAILABLE",
        editorUserId: null,
        claimedAt: null,
        lastNudgedAt: null,
      });
      expect(
        Object.prototype.hasOwnProperty.call(reopen.data, "revisionNote"),
      ).toBe(false);
      // Post session reset to EDITING/NOT_STARTED, stamps cleared, break closed.
      const reset = mocks.prisma.scheduledPost.updateMany.mock.calls[0]![0];
      expect(reset.data).toMatchObject({
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editStartedAt: null,
        editedByUserId: null,
      });
      // (G4) The departed editor's session is now ACCUMULATED, not discarded:
      // prior editBreakCount 1 + this session's 1 closed break = 2; net is the
      // prior 42s plus this session's positive contribution.
      expect(reset.data.editBreakCount).toBe(2);
      expect(typeof reset.data.editNetMs).toBe("number");
      expect(reset.data.editNetMs).toBeGreaterThan(42_000);
      const brk = mocks.prisma.editBreak.updateMany.mock.calls[0]![0];
      expect(brk.data).toEqual({ endedAt: expect.any(Date) });
    },
  );

  it("changing EDITOR → HEAD_EDITOR stays in the editor pool — NO detach", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "editor-1",
      role: "EDITOR",
    });
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-ed",
      userId: "editor-1",
      role: "HEAD_EDITOR",
      user: { name: "Ed", email: "e@example.com", image: null },
    });

    const result = await changeTeamRole(ORG_ID, "m-ed", "HEAD_EDITOR");

    expect(result.status).toBe("updated");
    // Still an editor → no departure → no transaction, no task detach.
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.prisma.editTask.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.editTask.updateMany).not.toHaveBeenCalled();
  });

  it("PROMOTING a MANAGER → EDITOR does NOT detach (was never an editor)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "coach-1",
      role: "MANAGER",
    });
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-mgr",
      userId: "coach-1",
      role: "EDITOR",
      user: { name: "Coach", email: "c@example.com", image: null },
    });

    const result = await changeTeamRole(ORG_ID, "m-mgr", "EDITOR");

    expect(result.status).toBe("updated");
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
    expect(mocks.prisma.editTask.findMany).not.toHaveBeenCalled();
  });
});

describe("setTeamMemberAlertEmailPref", () => {
  const ORG_OWNER = "org-1";
  const MANAGER_USER = "mgr-user";
  const EDITOR_USER = "editor-user";

  function stubActingRole(role: string) {
    mocks.prisma.brandTeamMember.findFirst.mockImplementation(
      async ({ where }: { where: { brandId?: string; userId?: string } }) => {
        if (where.userId === MANAGER_USER) return { role: "MANAGER" };
        if (where.userId === EDITOR_USER) return { role: "EDITOR" };
        return null;
      },
    );
  }

  function stubUpdate(enabled: boolean) {
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-1",
      userId: "mgr-user",
      role: "MANAGER",
      emailOnCreatorAlerts: enabled,
      user: { name: "Coach", email: "coach@example.com", image: null },
    });
  }

  it("404s a membership id that belongs to ANOTHER org (IDOR guard)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: "other-org",
      userId: "u-1",
    });

    expect(
      await setTeamMemberAlertEmailPref(ORG_ID, "m-foreign", ORG_OWNER, false),
    ).toEqual({ status: "not-found" });
    expect(mocks.prisma.brandTeamMember.update).not.toHaveBeenCalled();
  });

  it("forbids an EDITOR flipping someone ELSE's toggle", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "someone-else",
    });
    stubActingRole("EDITOR");

    expect(
      await setTeamMemberAlertEmailPref(ORG_ID, "m-1", EDITOR_USER, false),
    ).toEqual({ status: "forbidden" });
    expect(mocks.prisma.brandTeamMember.update).not.toHaveBeenCalled();
  });

  it("lets a MANAGER flip someone ELSE's toggle", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "someone-else",
    });
    stubActingRole("MANAGER");
    mocks.prisma.brandTeamMember.update.mockResolvedValue({
      id: "m-1",
      userId: "someone-else",
      role: "EDITOR",
      emailOnCreatorAlerts: false,
      user: { name: "Ed", email: "ed@example.com", image: null },
    });

    const result = await setTeamMemberAlertEmailPref(
      ORG_ID,
      "m-1",
      MANAGER_USER,
      false,
    );

    expect(result.status).toBe("updated");
    expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { emailOnCreatorAlerts: false } }),
    );
  });

  it("lets a MANAGER flip their OWN toggle (persists the new value)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: MANAGER_USER,
    });
    stubActingRole("MANAGER");
    stubUpdate(false);

    const result = await setTeamMemberAlertEmailPref(
      ORG_ID,
      "m-1",
      MANAGER_USER,
      false,
    );

    expect(result.status).toBe("updated");
    expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "m-1" },
        data: { emailOnCreatorAlerts: false },
      }),
    );
    if (result.status === "updated") {
      expect(result.member.emailOnCreatorAlerts).toBe(false);
    }
  });

  it("lets the OWNER flip ANY member's toggle", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "someone-else",
    });
    stubUpdate(true);

    const result = await setTeamMemberAlertEmailPref(
      ORG_ID,
      "m-1",
      ORG_OWNER,
      true,
    );

    expect(result.status).toBe("updated");
    expect(mocks.prisma.brandTeamMember.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { emailOnCreatorAlerts: true } }),
    );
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

  // ── DE1: removing an editor seat detaches their CLAIMED pool tasks ─────────
  it.each(["EDITOR", "HEAD_EDITOR"] as const)(
    "removing a %s seat with a CLAIMED task + open break: task → AVAILABLE, post reset, break closed",
    async (role) => {
      mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
        brandId: ORG_ID,
        userId: "editor-gone",
        role,
      });
      mocks.prisma.brandTeamMember.delete.mockResolvedValue({});
      // The departed editor holds ONE CLAIMED task in this org.
      mocks.prisma.editTask.findMany.mockResolvedValue([
        { id: "et-1", scheduledPostId: "sp-1" },
      ]);
      // lockEditPostRow re-reads the post under the FOR UPDATE lock.
      mocks.prisma.scheduledPost.findUnique.mockResolvedValue({
        id: "sp-1",
        editorState: "IN_PROGRESS",
        creativePhase: "EDITING",
        editStartedAt: new Date("2026-07-01T00:00:00.000Z"),
        editDoneAt: null,
        editNetMs: 42_000,
        editBreakCount: 1,
        editRevisionCount: 2,
        editedByUserId: "editor-gone",
      });
      mocks.prisma.editBreak.updateMany.mockResolvedValue({ count: 1 });
      // One CLOSED in-session break, folded into editBreakCount exactly once.
      mocks.prisma.editBreak.findMany.mockResolvedValue([
        {
          startedAt: new Date("2026-07-01T00:05:00.000Z"),
          endedAt: new Date("2026-07-01T00:10:00.000Z"),
        },
      ]);
      mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
      mocks.prisma.editTask.updateMany.mockResolvedValue({ count: 1 });

      const res = await removeTeamMember(ORG_ID, "m-ed", "owner");

      expect(res).toEqual({ status: "removed" });
      // The seat was deleted AND the detach ran inside one transaction.
      expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mocks.prisma.brandTeamMember.delete).toHaveBeenCalledWith({
        where: { id: "m-ed" },
      });
      // Only THIS editor's CLAIMED tasks in THIS org are detached.
      expect(mocks.prisma.editTask.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            editorUserId: "editor-gone",
            brandId: ORG_ID,
            status: "CLAIMED",
          },
        }),
      );
      // Open break closed (endedAt stamped) — the break-close write itself only
      // touches endedAt (the accumulators are written by the post reset below).
      const brk = mocks.prisma.editBreak.updateMany.mock.calls[0]![0];
      expect(brk.where).toEqual({ scheduledPostId: "sp-1", endedAt: null });
      expect(brk.data).toEqual({ endedAt: expect.any(Date) });
      // Post editor session reset so a NEW editor self-starts clean — the phase is
      // pinned back to EDITING and the editor stamps cleared.
      const reset = mocks.prisma.scheduledPost.updateMany.mock.calls[0]![0];
      expect(reset.where).toMatchObject({
        id: "sp-1",
        editorState: "IN_PROGRESS",
        editedByUserId: "editor-gone",
      });
      expect(reset.data).toMatchObject({
        creativePhase: "EDITING",
        editorState: "NOT_STARTED",
        editStartedAt: null,
        editedByUserId: null,
      });
      // (G4) Accumulators ARE now written — the departed editor's partial round is
      // CREDITED (prior 1 break + this session's 1 = 2; net = prior 42s + session),
      // not silently discarded.
      expect(reset.data.editBreakCount).toBe(2);
      expect(typeof reset.data.editNetMs).toBe("number");
      expect(reset.data.editNetMs).toBeGreaterThan(42_000);
      // Task reopened AVAILABLE, editor detached, revision note PRESERVED (not in data).
      const reopen = mocks.prisma.editTask.updateMany.mock.calls[0]![0];
      expect(reopen.where).toMatchObject({
        id: "et-1",
        status: "CLAIMED",
        editorUserId: "editor-gone",
      });
      expect(reopen.data).toEqual({
        status: "AVAILABLE",
        editorUserId: null,
        claimedAt: null,
        lastNudgedAt: null,
      });
      // revisionNote is NEVER written → the WHY on the durable row survives.
      expect(
        Object.prototype.hasOwnProperty.call(reopen.data, "revisionNote"),
      ).toBe(false);
    },
  );

  it("removing a NON-editor seat (MANAGER) does NOT run the editor-detach", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "coach-1",
      role: "MANAGER",
    });
    mocks.prisma.brandTeamMember.delete.mockResolvedValue({});

    const res = await removeTeamMember(ORG_ID, "m-mgr", "owner");

    expect(res).toEqual({ status: "removed" });
    expect(mocks.prisma.brandTeamMember.delete).toHaveBeenCalledWith({
      where: { id: "m-mgr" },
    });
    // No pool-task detach for a non-editor seat.
    expect(mocks.prisma.editTask.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.editTask.updateMany).not.toHaveBeenCalled();
  });

  it("removing an EDITOR with NO claimed tasks is a clean no-op detach (just the delete)", async () => {
    mocks.prisma.brandTeamMember.findUnique.mockResolvedValue({
      brandId: ORG_ID,
      userId: "editor-idle",
      role: "EDITOR",
    });
    mocks.prisma.brandTeamMember.delete.mockResolvedValue({});
    mocks.prisma.editTask.findMany.mockResolvedValue([]); // holds nothing

    const res = await removeTeamMember(ORG_ID, "m-idle", "owner");

    expect(res).toEqual({ status: "removed" });
    expect(mocks.prisma.editTask.findMany).toHaveBeenCalledTimes(1);
    // Nothing to reopen / reset / close.
    expect(mocks.prisma.editTask.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.editBreak.updateMany).not.toHaveBeenCalled();
  });
});
