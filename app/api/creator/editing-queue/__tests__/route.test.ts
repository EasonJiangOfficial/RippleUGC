/**
 * The one thing worth guarding on this route: the SPLIT.
 *
 * A delivered-but-unaccepted post is HELD and must land in `deliveries` so the
 * creator is told to act. A post merely out at the editor must land in
 * `inFlight`. The route must not restate `lib/posts/editor-hold.ts` to decide
 * that — it imports it, so this test uses the REAL predicates (they are not
 * mocked) and fails if anyone forks the logic.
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

vi.mock("@/lib/media/safe-url", () => ({
  getPublicUrlSafe: (p: string | null | undefined) => (p ? `https://cdn/${p}` : null),
}));

import { GET } from "../route";

const post = (over: Record<string, unknown>) => ({
  id: "p",
  description: "A post",
  scheduledAt: new Date("2026-09-01T10:00:00Z"),
  creativePhase: "EDITING",
  videoId: "raw",
  editedVideoId: null,
  editorState: "NOT_STARTED",
  editStartedAt: null,
  editorDeliveredAt: null,
  editedByUserId: null,
  campaign: null,
  editedVideo: null,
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
});

describe("GET /api/creator/editing-queue", () => {
  it("403s a non-creator", async () => {
    mockUserFindUnique.mockResolvedValue({ role: "BRAND", isCreatorEnabled: false });
    expect((await GET()).status).toBe(403);
  });

  it("files a delivered-but-unaccepted post under deliveries, not in flight", async () => {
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
    expect(body.deliveries.map((r: { id: string }) => r.id)).toEqual(["delivered"]);
    expect(body.inFlight).toEqual([]);
    expect(body.deliveries[0].editedVideo).toEqual({ id: "cut", filename: "final.mp4" });
    expect(body.deliveries[0].editedVideoUrl).toBe("https://cdn/a/final.mp4");
  });

  it("files an out-at-the-editor post under in flight", async () => {
    mockPostFindMany.mockResolvedValue([post({ id: "out" })]);
    const body = await (await GET()).json();
    expect(body.inFlight.map((r: { id: string }) => r.id)).toEqual(["out"]);
    expect(body.deliveries).toEqual([]);
  });

  it("an ACCEPTED cut is neither held nor listed", async () => {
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
    expect(body.inFlight).toEqual([]);
    expect(body.deliveries).toEqual([]);
  });

  it("a delivery still in the EDITING phase counts as a delivery, never as waiting", async () => {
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
    expect(body.deliveries.map((r: { id: string }) => r.id)).toEqual(["both"]);
    expect(body.inFlight).toEqual([]);
  });

  it("visible is false with no assigned editor, and false when the toggle is off", async () => {
    mockResolveSendClips.mockResolvedValue({
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: "Upload clips to your editor",
    });
    expect((await (await GET()).json()).visible).toBe(false);

    mockResolveSendClips.mockResolvedValue({
      allowed: true,
      hasAssignedEditor: true,
      editorName: "Sam",
      label: "Send clips to Sam",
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
      body.inFlight.map((r: { id: string; editorName: string }) => [r.id, r.editorName]),
    );
    expect(byId).toEqual({ a: "Rae", b: "Sam" });
  });
});
