/**
 * The two things worth guarding on this route: the STATE each row is filed
 * under, and WHO can see the page at all.
 *
 * `resolveEditingState` is NOT mocked — the real function decides, so a fork of
 * `lib/posts/editor-hold.ts`'s meaning of "held" fails here rather than making
 * the page lie.
 *
 * Visibility comes from `resolveEditingPageAccess`. ⚠️ As of 2026-08-21 that is
 * NO LONGER "wider than the send rule": both now require an assigned editor
 * (owner: *"… and also dont see the editing page"*). They still differ, and are
 * still reported separately, on ONE thing — an editing job already in flight
 * keeps the PAGE open after the assignment is removed, so a held post is not
 * stranded, while every SEND affordance stays gone.
 *
 * The route reads the ACTING creator (view-as aware), not the raw session, so
 * the page and its data agree about whose queue is on screen.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockActingUser = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: () => mockActingUser(),
}));

const mockUserFindUnique = vi.hoisted(() => vi.fn());
const mockUserFindMany = vi.hoisted(() => vi.fn());
const mockPostFindMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => mockUserFindUnique(...a),
      findMany: (...a: unknown[]) => mockUserFindMany(...a),
    },
    scheduledPost: { findMany: (...a: unknown[]) => mockPostFindMany(...a) },
  },
}));

const mockResolveSendClips = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/editing-access", () => ({
  resolveSendClipsAccess: (...a: unknown[]) => mockResolveSendClips(...a),
}));

const mockPageAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/editing-page-access", () => ({
  resolveEditingPageAccess: (...a: unknown[]) => mockPageAccess(...a),
}));

vi.mock("@/lib/media/safe-url", () => ({
  getPublicUrlSafe: (p: string | null | undefined) => (p ? `https://cdn/${p}` : null),
}));

import { GET } from "../route";

const post = (over: Record<string, unknown>) => ({
  id: "p",
  description: "A post",
  scheduledAt: new Date("2026-09-01T10:00:00Z"),
  status: "SCHEDULED",
  creativePhase: "EDITING",
  videoId: "raw",
  editedVideoId: null,
  editorState: "NOT_STARTED",
  editStartedAt: null,
  editorDeliveredAt: null,
  editedByUserId: null,
  campaign: null,
  editedVideo: null,
  editRevisionCount: 0,
  _count: { editAssets: 0 },
  // The jobs-list columns. Present on every fixture because they are present
  // on every real read: a fixture that omits a selected relation is the reason
  // this file stopped modelling the query it is meant to pin.
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  editAssets: [],
  editBreaks: [],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockActingUser.mockResolvedValue({ actingUserId: "c1", error: null });
  mockUserFindUnique.mockResolvedValue({
    role: "CREATOR",
    isCreatorEnabled: false,
    autoEditingEnabled: true,
  });
  mockUserFindMany.mockResolvedValue([]);
  mockPostFindMany.mockResolvedValue([]);
  mockResolveSendClips.mockResolvedValue({
    allowed: true,
    hasAssignedEditor: true,
    editorName: "Sam",
    label: "Send clips to Sam",
  });
  mockPageAccess.mockResolvedValue({
    visible: true,
    orgHasEditors: true,
    hasAssignedEditor: true,
    editorName: "Sam",
    orgs: [{ id: "b1", name: "Acme" }],
  });
});

const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const byState = (body: { rows: { id: string; state: string }[] }, state: string) =>
  ids(body.rows.filter((r) => r.state === state));

describe("GET /api/creator/editing-queue", () => {
  /**
   * Owner, 2026-08-20: *"there should only be editing jobs showing ... not past
   * videos that were psoted that werent using any editors"*. The prefilter is a
   * deliberate SUPERSET, so this is the level the narrowing has to hold at.
   */
  it("drops a posted video no editor ever touched, and keeps the real jobs", async () => {
    mockPostFindMany.mockResolvedValue([
      // Dragged into the planner's Editing column, nobody asked, already live.
      post({ id: "self", status: "PUBLISHED" }),
      // Spare clips in the tray on a post that already went out.
      post({
        id: "clips",
        status: "PUBLISHED",
        creativePhase: "FILMING",
        _count: { editAssets: 4 },
      }),
      post({ id: "out" }),
      post({ id: "kept", status: "PUBLISHED", videoId: "cut", editedVideoId: "cut" }),
    ]);
    const res = await GET();
    const body = (await res.json()) as { rows: Array<{ id: string; state: string }> };
    expect(body.rows.map((r) => r.id)).toEqual(["out", "kept"]);
    expect(body.rows.map((r) => r.state)).toEqual(["AWAITING_EDITOR", "IN_USE"]);
  });

  it("403s a non-creator", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    expect((await GET()).status).toBe(403);
  });

  it("files a delivered-but-unaccepted post as DELIVERED, never as waiting", async () => {
    mockPostFindMany.mockResolvedValue([
      post({
        id: "delivered",
        creativePhase: "FEEDBACK",
        videoId: "raw",
        editedVideoId: "cut",
        editorState: "DONE",
        editorDeliveredAt: new Date("2026-08-19T09:00:00Z"),
        editedVideo: { id: "cut", filename: "final.mp4", storagePath: "a/final.mp4" },
      }),
    ]);
    const body = await (await GET()).json();
    expect(byState(body, "DELIVERED")).toEqual(["delivered"]);
    expect(body.rows[0].editedVideo).toEqual({ id: "cut", filename: "final.mp4" });
    expect(body.rows[0].editedVideoUrl).toBe("https://cdn/a/final.mp4");
  });

  it("files an out-at-the-editor post as AWAITING_EDITOR", async () => {
    mockPostFindMany.mockResolvedValue([post({ id: "out" })]);
    const body = await (await GET()).json();
    expect(byState(body, "AWAITING_EDITOR")).toEqual(["out"]);
  });

  it("an ACCEPTED cut is still listed, as IN_USE", async () => {
    // It used to be dropped by both predicates and vanish off the page named
    // after it, so the creator never saw the finished job.
    mockPostFindMany.mockResolvedValue([
      post({
        id: "accepted",
        creativePhase: "FEEDBACK",
        videoId: "cut",
        editedVideoId: "cut",
        editedVideo: { id: "cut", filename: "f.mp4", storagePath: "a/f.mp4" },
      }),
    ]);
    const body = await (await GET()).json();
    expect(byState(body, "IN_USE")).toEqual(["accepted"]);
  });

  it("a delivery still in the EDITING phase is a delivery, never waiting", async () => {
    mockPostFindMany.mockResolvedValue([
      post({
        id: "both",
        creativePhase: "EDITING",
        videoId: "raw",
        editedVideoId: "cut",
        editedVideo: { id: "cut", filename: "f.mp4", storagePath: "a/f.mp4" },
      }),
    ]);
    const body = await (await GET()).json();
    expect(byState(body, "DELIVERED")).toEqual(["both"]);
    expect(byState(body, "AWAITING_EDITOR")).toEqual([]);
  });

  it("staged clips on an unsent post are listed as READY_TO_SEND", async () => {
    mockPostFindMany.mockResolvedValue([
      post({ id: "staged", creativePhase: "FILMING", _count: { editAssets: 4 } }),
    ]);
    const body = await (await GET()).json();
    expect(byState(body, "READY_TO_SEND")).toEqual(["staged"]);
    expect(body.rows[0].editAssetCount).toBe(4);
  });

  it("visible follows the PAGE rule (org with editors), not the send rule", async () => {
    // The correction of 2026-08-19: a creator whose org employs editors sees
    // the page even with nobody assigned to them yet, and the sidebar row reads
    // this exact field.
    mockResolveSendClips.mockResolvedValue({
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    });
    mockPageAccess.mockResolvedValue({
      visible: true,
      orgHasEditors: true,
      hasAssignedEditor: false,
      editorName: null,
      orgs: [{ id: "b1", name: "Acme" }],
    });
    const body = await (await GET()).json();
    expect(body.visible).toBe(true);
    expect(body.hasAssignedEditor).toBe(false);
    expect(body.orgs).toEqual([{ id: "b1", name: "Acme" }]);
  });

  it("visible is false with no org editors, and false when the toggle is off", async () => {
    mockPageAccess.mockResolvedValue({
      visible: false,
      orgHasEditors: false,
      hasAssignedEditor: false,
      editorName: null,
      orgs: [],
    });
    expect((await (await GET()).json()).visible).toBe(false);

    mockPageAccess.mockResolvedValue({
      visible: true,
      orgHasEditors: true,
      hasAssignedEditor: true,
      editorName: "Sam",
      orgs: [{ id: "b1", name: "Acme" }],
    });
    mockUserFindUnique.mockResolvedValue({
      role: "CREATOR",
      isCreatorEnabled: false,
      autoEditingEnabled: false,
    });
    expect((await (await GET()).json()).visible).toBe(false);
  });

  it("names the editor who picked the row up, falling back to the assigned one", async () => {
    mockUserFindMany.mockResolvedValue([{ id: "e9", name: "Rae" }]);
    mockPostFindMany.mockResolvedValue([
      post({ id: "a", editedByUserId: "e9" }),
      post({ id: "b" }),
    ]);
    const body = await (await GET()).json();
    const byId = Object.fromEntries(
      body.rows.map((r: { id: string; editorName: string }) => [r.id, r.editorName]),
    );
    expect(byId).toEqual({ a: "Rae", b: "Sam" });
  });
});
