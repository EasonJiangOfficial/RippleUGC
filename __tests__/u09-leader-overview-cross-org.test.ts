/**
 * U09 — the leader editor drill-down must not leak an EX-member's CURRENT
 * other-org work.
 *
 * `removeCreatorFromOrg` deletes the BrandMembership but historically left the
 * `EditorAssignment(brandId=A, editorUserId=E, creatorUserId=C)` row behind. The
 * leader reads in lib/editor/leader-overview.ts keyed that table on
 * `{ brandId, editorUserId }` alone, so the STALE row still matched and org A's
 * manager received the departed creator's org-B scripts, campaign names and raw
 * video URLs (defect 1) plus org-B draft COUNTS (defect 2).
 *
 * The sibling reads in this same family all carry the membership intersection
 * (lib/editor/leader-overview.ts:getOrgEditorCompletedPosts,
 * lib/editor/analytics.ts:getEditorProductivity, lib/va/leader-overview.ts) —
 * these two were the holes.
 *
 * Prisma is an in-memory faithful store: the where-matcher RESOLVES the
 * `creator/user: { creatorMemberships: { some: { brandId } } }` clause against
 * the membership rows, and THROWS on any clause it does not model, so a test can
 * never pass because the fake silently ignored a filter.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

type Row = Record<string, any>;

const ORG_A = "org-a";
const ORG_B = "org-b";
const EDITOR_E = "editor-e";
const CREATOR_C = "creator-c"; // left org A, now in org B
const CREATOR_D = "creator-d"; // still in org A — must SURVIVE the fix

const ORG_B_SCRIPT = "ORG-B-SECRET-SCRIPT-do-not-leak";
const ORG_B_CAMPAIGN = "Org B Q4 Launch";
const ORG_B_STORAGE = "orgb/raw/unreleased-hero-cut.mp4";

const store = vi.hoisted(() => ({
  users: [] as Row[],
  memberships: [] as Row[], // BrandMembership(brandId, creatorId)
  teamMembers: [] as Row[], // BrandTeamMember(brandId, userId, role, user)
  assignments: [] as Row[], // EditorAssignment(brandId, editorUserId, creatorUserId)
  posts: [] as Row[], // ScheduledPost
  editRequests: [] as Row[], // Delivered pool jobs, scoped through current membership
}));

/** Relation key -> the column on the row holding that relation's user id. */
const REL_USER_KEY: Record<string, string> = {
  user: "userId",
  creator: "creatorUserId",
};

const helpers = vi.hoisted(() => {
  const isMember = (userId: string, brandId: string) =>
    store.memberships.some(
      (m: Row) => m.creatorId === userId && m.brandId === brandId,
    );

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where ?? {}).every(([key, cond]) => {
      if (key === "OR") return (cond as Row[]).some((part) => matches(row, part));
      if (key === "AND") return (Array.isArray(cond) ? cond : [cond]).every((part) => matches(row, part));
      if (key === "plannedEditRequests") {
        if (!("none" in cond)) throw new Error("unsupported request relation");
        return !(row.plannedEditRequests ?? []).some((request: Row) => matches(request, cond.none));
      }
      if (cond && typeof cond === "object" && !(cond instanceof Date)) {
        if ("not" in cond && cond.not === null) return row[key] != null;
        if (Array.isArray((cond as Row).in)) {
          return (cond as Row).in.includes(row[key]);
        }
        const userKey = REL_USER_KEY[key];
        const brandId = (cond as Row).creatorMemberships?.some?.brandId;
        if (userKey && typeof brandId === "string") {
          return isMember(row[userKey], brandId);
        }
        throw new Error(
          `u09 fake prisma: unmodelled where clause ${key}=${JSON.stringify(cond)}`,
        );
      }
      return row[key] === cond;
    });

  return { matches };
});

const txMock = vi.hoisted(() => ({
  // removeCreatorFromOrg's campaign row lock (Campaign before ConnectedAccount).
  $queryRaw: vi.fn(async () => [] as Row[]),
  brandMembership: { deleteMany: vi.fn(async () => ({ count: 1 })) },
  campaign: {
    findMany: vi.fn(async () => [] as Row[]),
    updateMany: vi.fn(async () => ({ count: 0 })),
  },
  connectedAccount: { updateMany: vi.fn(async () => ({ count: 0 })) },
  creatorPayoutInfo: { deleteMany: vi.fn(async () => ({ count: 0 })) },
  editorAssignment: { deleteMany: vi.fn(async () => ({ count: 1 })) },
}));

const mockPrisma = vi.hoisted(() => ({
  $transaction: vi.fn(async (fn: (tx: any) => Promise<unknown>) => fn(txMock)),
  brandTeamMember: {
    findFirst: vi.fn(
      async ({ where }: { where: Row }) =>
        store.teamMembers.find((r: Row) =>
          helpers.matches(r, where),
        ) ?? null,
    ),
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.teamMembers.filter((r: Row) =>
        helpers.matches(r, where),
      ),
    ),
  },
  editorAssignment: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.assignments.filter((r: Row) =>
        helpers.matches(r, where),
      ),
    ),
  },
  editRequest: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.editRequests.filter((r: Row) => helpers.matches(r, where))),
  },
  scheduledPost: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.posts.filter((r: Row) =>
        helpers.matches(r, where),
      ),
    ),
    groupBy: vi.fn(async ({ where }: { where: Row }) => {
      const counts = new Map<string, number>();
      for (const p of store.posts as Row[]) {
        if (helpers.matches(p, where)) {
          counts.set(p.userId, (counts.get(p.userId) ?? 0) + 1);
        }
      }
      return [...counts].map(([userId, n]) => ({
        userId,
        _count: { _all: n },
      }));
    }),
  },
  user: {
    findMany: vi.fn(async ({ where }: { where: Row }) =>
      store.users.filter((r: Row) =>
        helpers.matches(r, where),
      ),
    ),
    findUnique: vi.fn(
      async ({ where }: { where: Row }) =>
        store.users.find((r: Row) =>
          helpers.matches(r, where),
        ) ?? null,
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (path: string) => `https://cdn.test/${path}`,
}));
vi.mock("@/lib/creator-lifecycle-lock", () => ({
  acquireCreatorLifecycleLock: vi.fn(async () => undefined),
}));
vi.mock("@/lib/community/opportunities/lock-order", () => ({
  lockCommunityRow: vi.fn(async () => undefined),
  withOpportunityTxRetry: vi.fn(async (fn: () => Promise<unknown>) => fn()),
}));
vi.mock("@/lib/community/opportunities/forced-decline", () => ({
  forceDeclineMemberApplications: vi.fn(async () => []),
}));
vi.mock("@/lib/community/opportunities/notifications", () => ({
  notifyApplicationDecision: vi.fn(async () => undefined),
}));
vi.mock("@/lib/editor/pool-org-cleanup", () => ({
  cleanupCreatorPoolTasks: vi.fn(async () => ({
    deletedAvailable: 0,
    voidedClaimed: 0,
  })),
}));

import {
  getOrgEditorDetail,
  getOrgEditorsOverview,
} from "@/lib/editor/leader-overview";
import { removeCreatorFromOrg } from "@/lib/remove-creator";

function editingPost(id: string, userId: string, opts: Row): Row {
  return {
    id,
    userId,
    creativePhase: "EDITING",
    // A handed-off post carries the claim clock; since 2026-10-13 that, not the
    // column, is what puts it in an editor's queue.
    editClaimDueAt: new Date("2099-01-01T00:00:00Z"),
    editDeliveryDueAt: null,
    editorState: "NOT_STARTED",
    editedByUserId: null,
    editStartedAt: null,
    editDoneAt: null,
    editNetMs: null,
    editBreakCount: null,
    editRevisionCount: 0,
    plannedEditRequests: [],
    batchEditRequest: null,
    scheduledAt: new Date("2026-08-01T10:00:00Z"),
    ...opts,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.users = [
    { id: EDITOR_E, name: "Ed", email: "ed@x.com", image: null },
    { id: CREATOR_C, name: "Cara", email: "cara@x.com", image: null },
    { id: CREATOR_D, name: "Dana", email: "dana@x.com", image: null },
  ];
  // C was REMOVED from org A (no row for org A) and joined org B.
  store.memberships = [
    { brandId: ORG_B, creatorId: CREATOR_C },
    { brandId: ORG_A, creatorId: CREATOR_D },
  ];
  store.teamMembers = [
    {
      brandId: ORG_A,
      userId: EDITOR_E,
      role: "EDITOR",
      user: { name: "Ed", email: "ed@x.com", image: null },
    },
  ];
  // The STALE assignment survived the removal, alongside a legitimate one.
  store.assignments = [
    { brandId: ORG_A, editorUserId: EDITOR_E, creatorUserId: CREATOR_C },
    { brandId: ORG_A, editorUserId: EDITOR_E, creatorUserId: CREATOR_D },
  ];
  store.posts = [
    editingPost("post-c", CREATOR_C, {
      description: "org b draft",
      script: ORG_B_SCRIPT,
      campaign: { id: "camp-b", name: ORG_B_CAMPAIGN },
      video: {
        id: "vid-b",
        filename: "hero.mp4",
        durationSec: 30,
        storagePath: ORG_B_STORAGE,
        thumbnailPath: null,
      },
    }),
    editingPost("post-d", CREATOR_D, {
      description: "org a draft",
      script: "org a script",
      campaign: { id: "camp-a", name: "Org A Campaign" },
      video: {
        id: "vid-a",
        filename: "a.mp4",
        durationSec: 12,
        storagePath: "orga/raw/a.mp4",
        thumbnailPath: null,
      },
    }),
  ];
  store.editRequests = [
    { id: "pool-c", creatorUserId: CREATOR_C, editorUserId: EDITOR_E,
      status: "DELIVERED", deliveredVideoCount: 2, videoCount: 2,
      scheduledPostId: null, plannedPostIds: null },
  ];
});

describe("U09 leader editor drill-down — cross-org leak via a stale EditorAssignment", () => {
  it("defect 1: getOrgEditorDetail returns no ex-member and none of their org-B content", async () => {
    const detail = await getOrgEditorDetail(ORG_A, EDITOR_E);
    expect(detail).not.toBeNull();

    expect(detail!.students.map((s) => s.id)).toEqual([CREATOR_D]);

    // Assert the DATA, not a status code: nothing of org B may appear anywhere
    // in the payload — not the script, not the campaign name, not the raw URL.
    const payload = JSON.stringify(detail);
    expect(payload).not.toContain(ORG_B_SCRIPT);
    expect(payload).not.toContain(ORG_B_CAMPAIGN);
    expect(payload).not.toContain(ORG_B_STORAGE);
    expect(payload).not.toContain("cara@x.com");

    // The legitimate org-A student is untouched (the fix must not over-filter).
    expect(detail!.students[0].videos.map((v) => v.video?.url)).toEqual([
      "https://cdn.test/orga/raw/a.mp4",
    ]);
  });

  it("defect 2: the overview counts only current members", async () => {
    const rows = await getOrgEditorsOverview(ORG_A);
    expect(rows).toHaveLength(1);
    expect(rows[0].assignedStudents).toBe(1);
    expect(rows[0].inEditingNow).toBe(1);

    const detail = await getOrgEditorDetail(ORG_A, EDITOR_E);
    expect(detail!.editor.assignedStudents).toBe(1);
    expect(detail!.editor.inEditingNow).toBe(1);
  });

  it("belt-and-braces: removeCreatorFromOrg deletes the org's EditorAssignment rows", async () => {
    await removeCreatorFromOrg(ORG_A, CREATOR_C);
    expect(txMock.editorAssignment.deleteMany).toHaveBeenCalledWith({
      where: { brandId: ORG_A, creatorUserId: CREATOR_C },
    });
  });
});
