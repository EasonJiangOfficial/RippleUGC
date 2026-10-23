import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  scheduledPost: { findMany: vi.fn() },
  editorAssignment: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
}));
const discord = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/discord/editor-contact", () => ({
  editorDiscordContact: discord,
}));
import { postEditorContacts } from "../post-editor-contact";
const named = {
  id: "named",
  name: "Named editor",
  discordUserId: "100000000000000001",
};
const pool = {
  id: "pool",
  name: "Pool editor",
  discordUserId: "100000000000000002",
};
const row = (over = {}) => ({
  id: "post",
  creativePhase: "EDITING",
  editorState: "NOT_STARTED",
  editClaimDueAt: null,
  editDeliveryDueAt: null,
  editedByUserId: null,
  plannedEditRequests: [],
  ...over,
});
beforeEach(() => {
  vi.clearAllMocks();
  db.scheduledPost.findMany.mockResolvedValue([]);
  db.editorAssignment.findMany.mockResolvedValue([{ editor: named }]);
  db.user.findMany.mockResolvedValue([]);
  discord.mockResolvedValue({
    discordUsername: "linked.editor",
    discordMention: "<@100000000000000002>",
  });
});
describe("assigned editor contact privacy and rail selection", () => {
  it("bounds the post query to the creator and never looks up foreign identities", async () => {
    expect((await postEditorContacts("creator", ["foreign"])).size).toBe(0);
    expect(db.scheduledPost.findMany.mock.calls[0][0].where).toEqual({
      userId: "creator",
      id: { in: ["foreign"] },
    });
    expect(discord).not.toHaveBeenCalled();
    expect(db.editorAssignment.findMany).not.toHaveBeenCalled();
  });
  it("uses the pool claimant even if a general named editor is assigned", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ status: "CLAIMED", editor: pool }] }),
    ]);
    const contact = (await postEditorContacts("creator", ["post"])).get("post");
    expect(contact?.name).toBe("Pool editor");
    expect(discord).toHaveBeenCalledWith(pool.discordUserId);
    expect(db.editorAssignment.findMany).not.toHaveBeenCalled();
  });
  it("reports waiting for an unclaimed pool request, without leaking the named editor", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ status: "AVAILABLE", editor: null }] }),
    ]);
    expect(
      (await postEditorContacts("creator", ["post"])).get("post")?.state,
    ).toBe("WAITING");
    expect(discord).not.toHaveBeenCalled();
  });
  it("keeps the named editor identity after a manual column move", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      row({ creativePhase: "FILMING", editClaimDueAt: new Date() }),
    ]);
    expect(
      (await postEditorContacts("creator", ["post"])).get("post")?.name,
    ).toBe("Named editor");
    expect(db.editorAssignment.findMany.mock.calls[0][0].where).toEqual({
      creatorUserId: "creator",
    });
  });
  it("does not guess among multiple named assignments before a job has an owner", async () => {
    // A named hand-off nobody has claimed: the claim clock is the job.
    db.scheduledPost.findMany.mockResolvedValue([row({ editClaimDueAt: new Date() })]);
    db.editorAssignment.findMany.mockResolvedValue([
      { editor: named },
      { editor: pool },
    ]);
    expect(
      (await postEditorContacts("creator", ["post"])).get("post")?.state,
    ).toBe("WAITING");
    expect(discord).not.toHaveBeenCalled();
  });
  it("does not expose a former claimant after cancellation", async () => {
    db.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ status: "CANCELLED", editor: pool }] }),
    ]);
    expect(
      (await postEditorContacts("creator", ["post"])).get("post"),
    ).toBeNull();
    expect(discord).not.toHaveBeenCalled();
  });
});
