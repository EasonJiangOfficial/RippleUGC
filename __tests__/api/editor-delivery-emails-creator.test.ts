/**
 * The round trip the owner actually asked for: the editor presses Finish with
 * a cut attached, and the CREATOR gets a real email.
 *
 * Every other test on this path stubs `@/lib/notification-service`, so it pins
 * "the route calls the notifier" and nothing past it. This one stubs only the
 * database, and walks the whole chain for real:
 *
 *   PATCH /api/editor/videos/[id] { action: "FINISH", deliveredVideoId }
 *     -> notifyCreatorEditDelivered   (lib/notification-service.ts)
 *     -> createNotification           (no skipEmail)
 *     -> maybeEnqueueNotificationEmail -> enqueueNotificationEmail
 *     -> enqueueEmail                 (lib/email/outbox.ts)
 *     -> a PENDING EmailOutbox row addressed to the creator
 *
 * worker/email-outbox.ts drains that row every 60s, so the row IS the email.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireEditorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/auth", () => ({
  requireEditor: () => requireEditorMock(),
}));

const prismaMock = vi.hoisted(() => ({
  scheduledPost: { findUnique: vi.fn(), updateMany: vi.fn() },
  video: { findUnique: vi.fn() },
  editBreak: { findFirst: vi.fn() },
  notification: { create: vi.fn() },
  user: { findUnique: vi.fn() },
  emailOutbox: { findUnique: vi.fn(), create: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

const lockEditPostRowMock = vi.hoisted(() => vi.fn());
const closeBreaksMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/editor/locked-post", () => ({
  lockEditPostRow: (...a: unknown[]) => lockEditPostRowMock(...a),
  closeAndSummarizeSessionBreaks: (...a: unknown[]) => closeBreaksMock(...a),
}));

delete process.env.NEXT_PUBLIC_APP_URL;
process.env.NEXTAUTH_URL = "https://app.test.com";

import { PATCH } from "@/app/api/editor/videos/[id]/route";

const IN_PROGRESS_ROW = {
  id: "post-1",
  userId: "creator-1",
  creativePhase: "EDITING",
  editorState: "IN_PROGRESS",
  editStartedAt: new Date("2026-08-18T09:00:00Z"),
  editDoneAt: null,
  editedByUserId: "editor-1",
  editNetMs: 0,
  editBreakCount: 0,
  editRevisionCount: 2,
  description: "Morning routine",
  script: null,
};

function call(body: unknown) {
  return PATCH(
    new NextRequest("http://localhost/api/editor/videos/post-1", {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    }),
    { params: Promise.resolve({ id: "post-1" }) },
  );
}

/** The row `enqueueEmail` tried to insert, or null. */
function outboxRow() {
  const call = prismaMock.emailOutbox.create.mock.calls[0];
  return call ? (call[0].data as Record<string, string>) : null;
}

beforeEach(() => {
  vi.clearAllMocks();
  requireEditorMock.mockResolvedValue({
    userId: "editor-1",
    creatorUserIds: ["creator-1"],
    error: null,
  });
  prismaMock.scheduledPost.findUnique.mockResolvedValue(IN_PROGRESS_ROW);
  prismaMock.editBreak.findFirst.mockResolvedValue(null);
  prismaMock.video.findUnique.mockResolvedValue({ userId: "editor-1" });
  lockEditPostRowMock.mockResolvedValue(IN_PROGRESS_ROW);
  closeBreaksMock.mockResolvedValue({ closedMs: 0, closedCount: 0 });
  prismaMock.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.$transaction.mockImplementation(
    async (cb: (tx: unknown) => Promise<unknown>) => cb(prismaMock),
  );
  // The editor lookup (name) and the creator lookup (email) hit the same table.
  prismaMock.user.findUnique.mockImplementation(
    async (args: { where: { id: string } }) =>
      args.where.id === "editor-1"
        ? { name: "Sam Rivera", email: "editor@test.com" }
        : { name: "Dana Creator", email: "creator@test.com" },
  );
  prismaMock.notification.create.mockResolvedValue({ id: "notif-1" });
  prismaMock.emailOutbox.findUnique.mockResolvedValue(null);
  prismaMock.emailOutbox.create.mockResolvedValue({ id: "outbox-1" });
});

describe("editor Finish -> the creator's delivery email", () => {
  it("queues a PENDING EmailOutbox row addressed to the creator", async () => {
    const res = await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    expect(res.status).toBe(200);

    const row = outboxRow();
    expect(row).not.toBeNull();
    expect(row!.to).toBe("creator@test.com");
    expect(row!.status).toBe("PENDING");
    expect(row!.subject).toBe("Your edited video is back");
    // Exactly-once per notification row.
    expect(row!.messageKey).toBe("notify-notif-1");
  });

  it("the email body names the editor, the video and the absolute post link", async () => {
    await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    const html = outboxRow()!.htmlBody;
    expect(html).toContain("Sam Rivera");
    expect(html).toContain("Morning routine");
    // Absolute, never a bare "/posts/..." that Apple Mail rewrites to nothing.
    expect(html).toContain("https://app.test.com/posts/post-1");
  });

  it("sends nothing when Finish carries no cut (the Drive path)", async () => {
    await call({ action: "FINISH" });
    expect(prismaMock.emailOutbox.create).not.toHaveBeenCalled();
  });

  it("sends nothing to a creator with no email on file", async () => {
    prismaMock.user.findUnique.mockImplementation(
      async (args: { where: { id: string } }) =>
        args.where.id === "editor-1"
          ? { name: "Sam Rivera", email: "editor@test.com" }
          : { name: "Dana Creator", email: null },
    );
    const res = await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    expect(res.status).toBe(200);
    expect(prismaMock.notification.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.emailOutbox.create).not.toHaveBeenCalled();
  });

  it("a dead outbox does not fail the editor's Finish", async () => {
    prismaMock.emailOutbox.findUnique.mockRejectedValue(new Error("db down"));
    prismaMock.emailOutbox.create.mockRejectedValue(new Error("db down"));
    const res = await call({ action: "FINISH", deliveredVideoId: "cut-1" });
    expect(res.status).toBe(200);
  });
});
