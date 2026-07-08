/**
 * notifyEditorsRevisionRequested — FIX 2 (Ultra Inc 4, plan §3): the VA's
 * "Needs changes" note must reach the editor's notification body, not be dropped.
 *
 * These assert the CONCRETE body the editor receives (the boundary is
 * prisma.notification.create's `data.body`), and that a blank / whitespace-only
 * note degrades to the generic body with NO dangling "Revision note:". Lives
 * under lib/va because it guards the VA brand-approval revision path
 * (lib/va/brand-decision → notifyEditorsRevisionRequested).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  notification: { create: vi.fn() },
  user: { findUnique: vi.fn() },
  editorAssignment: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// createNotification enqueues the editor email onto the outbox — mock that
// boundary so no real provider call happens.
const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueueEmail }));

process.env.NEXTAUTH_URL = "https://app.test.com";
process.env.RESEND_API_KEY = "re_test_123";

import { notifyEditorsRevisionRequested } from "@/lib/notification-service";

/** The body of the first created Notification row (what the editor reads). */
function createdBody(): string {
  const first = mockPrisma.notification.create.mock.calls[0]?.[0] as
    | { data?: { body?: string } }
    | undefined;
  return first?.data?.body ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.editorAssignment.findMany.mockResolvedValue([{ editorUserId: "editor-1" }]);
  mockPrisma.user.findUnique.mockResolvedValue({ name: "Jordan Lee", email: "editor@test.com" });
  mockPrisma.notification.create.mockResolvedValue({ id: "notif-1" });
  mockEnqueueEmail.mockResolvedValue(undefined);
});

describe("notifyEditorsRevisionRequested — FIX 2 revision-note threading", () => {
  it("appends the VA note to the editor's notification body when present", async () => {
    await notifyEditorsRevisionRequested({
      creatorUserId: "creator-1",
      postId: "post-1",
      videoLabel: "Nike spring cut",
      note: "tighten the hook to 2 seconds",
    });

    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(1);
    const body = createdBody();
    expect(body).toBe(
      'Jordan Lee sent "Nike spring cut" back for revision. Revision note: tighten the hook to 2 seconds',
    );
    // The editor genuinely sees the feedback text (not just a generic prompt).
    expect(body).toContain("tighten the hook to 2 seconds");
  });

  it("keeps the body generic (no 'Revision note:') when the note is omitted", async () => {
    await notifyEditorsRevisionRequested({
      creatorUserId: "creator-1",
      postId: "post-1",
      videoLabel: "Nike spring cut",
    });

    const body = createdBody();
    expect(body).toBe('Jordan Lee sent "Nike spring cut" back for revision.');
    expect(body).not.toContain("Revision note");
  });

  it("degrades a whitespace-only note to the generic body (no dangling label, no crash)", async () => {
    await notifyEditorsRevisionRequested({
      creatorUserId: "creator-1",
      postId: "post-1",
      videoLabel: "Nike spring cut",
      note: "    ",
    });

    const body = createdBody();
    expect(body).toBe('Jordan Lee sent "Nike spring cut" back for revision.');
    expect(body).not.toContain("Revision note");
  });

  it("with no assigned editor: no notification created, no crash (note is irrelevant)", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([]);

    await expect(
      notifyEditorsRevisionRequested({
        creatorUserId: "creator-1",
        postId: "post-1",
        videoLabel: "x",
        note: "please fix",
      }),
    ).resolves.toBeUndefined();

    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
  });
});
