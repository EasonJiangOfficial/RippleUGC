/**
 * The MISSING half of the round trip. `notifyEditorsVideoHandedOff` fires
 * creator -> editor; NOTHING fired editor -> creator, so a creator learned
 * their cut had arrived only by opening the planner slide-out on that exact
 * row, or by noticing the post silently failed to publish.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  notification: { create: vi.fn(), findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  editorAssignment: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueueEmail }));

delete process.env.NEXT_PUBLIC_APP_URL;
process.env.NEXTAUTH_URL = "https://app.test.com";
process.env.RESEND_API_KEY = "re_test_123";

import { notifyCreatorEditDelivered } from "@/lib/notification-service";

function created() {
  return mockPrisma.notification.create.mock.calls.map((c) => c[0].data);
}

beforeEach(() => {
  vi.clearAllMocks();
  let n = 0;
  mockPrisma.notification.create.mockImplementation(async () => ({
    id: `notif-${++n}`,
  }));
  mockPrisma.notification.findUnique.mockResolvedValue(null);
  mockPrisma.user.findUnique.mockResolvedValue({
    name: "Sam Rivera",
    email: "creator@test.com",
  });
  mockEnqueueEmail.mockResolvedValue(undefined);
});

describe("notifyCreatorEditDelivered", () => {
  it("tells the CREATOR, names the editor, and links to the post that is held", async () => {
    await notifyCreatorEditDelivered({
      creatorUserId: "creator-1",
      editorUserId: "editor-1",
      postId: "post-1",
      videoLabel: "Morning routine",
      revisionCount: 0,
    });

    const rows = created();
    expect(rows).toHaveLength(1);
    expect(rows[0].userId).toBe("creator-1");
    expect(rows[0].type).toBe("EDITOR_DELIVERY_READY");
    expect(rows[0].linkUrl).toBe("/posts/post-1");
    expect(rows[0].body).toContain("Sam Rivera");
    expect(rows[0].body).toContain("Morning routine");
    // It must name the control that actually releases the publish hold.
    expect(rows[0].body).toContain("Use this video");
  });

  it("sends the email side-channel, like its hand-off sibling", async () => {
    await notifyCreatorEditDelivered({
      creatorUserId: "creator-1",
      editorUserId: "editor-1",
      postId: "post-1",
      videoLabel: "Morning routine",
    });
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
  });

  it("falls back when the editor has no name", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      name: "   ",
      email: "creator@test.com",
    });
    await notifyCreatorEditDelivered({
      creatorUserId: "creator-1",
      editorUserId: "editor-1",
      postId: "post-1",
      videoLabel: "",
    });
    expect(created()[0].body).toContain("Your editor");
    expect(created()[0].body).toContain("a video");
  });

  it("a SECOND delivery after a revision round is not deduped away as the first", async () => {
    await notifyCreatorEditDelivered({
      creatorUserId: "c", editorUserId: "e", postId: "post-1",
      videoLabel: "x", revisionCount: 0,
    });
    await notifyCreatorEditDelivered({
      creatorUserId: "c", editorUserId: "e", postId: "post-1",
      videoLabel: "x", revisionCount: 1,
    });
    const keys = created().map((r) => r.dedupeKey);
    expect(new Set(keys).size).toBe(2);
  });
});
