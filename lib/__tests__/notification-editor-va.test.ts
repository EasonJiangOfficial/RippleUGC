/**
 * Editor / VA team-staff notifications (lib/notification-service.ts).
 *
 * These are REALISTIC NEGATIVE tests — each asserts the concrete side effects
 * (which user rows are / are NOT created, the exact type + dedupeKey, the
 * ABSOLUTE email link) and the money-safety invariant (an editor/VA body MUST
 * NEVER carry earnings/pay). A test here FAILS if the notifier over-notifies,
 * addresses the wrong recipient, drops the email, or leaks money.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  notification: { create: vi.fn(), findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  editorAssignment: { findMany: vi.fn() },
  vaAssignment: { findUnique: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Mock the email OUTBOX (the boundary createNotification enqueues onto) ────
const mockEnqueueEmail = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mockEnqueueEmail }));

// appUrl() prefers NEXT_PUBLIC_APP_URL then NEXTAUTH_URL — set the latter so the
// email link is ABSOLUTE (the whole point of the outbox path on a worker replica
// that would otherwise render a scheme-less, Apple-Mail-breaking href).
delete process.env.NEXT_PUBLIC_APP_URL;
process.env.NEXTAUTH_URL = "https://app.test.com";
process.env.RESEND_API_KEY = "re_test_123";

import {
  notifyEditorsRevisionRequested,
  notifyEditorsVideoHandedOff,
  notifyEditorQueueReminder,
  notifyEditorThroughputStrong,
  notifyVaVideoScheduled,
} from "@/lib/notification-service";

// A regex that trips on ANY money/earnings leak. Team staff (editor/VA) must
// never receive pay information — only the creator's own inbox may.
const MONEY = /\$|\bpaid\b|\bpay\b|payout|earn(ing)?s?|revenue|\bcpm\b|\bbonus\b|dollar|USD/i;

/** Collect the (title, body) of every notification.create call. */
function createdMessages(): Array<{ userId: string; type: string; title: string; body: string; dedupeKey?: string; linkUrl?: string }> {
  return mockPrisma.notification.create.mock.calls.map((c) => c[0].data);
}

beforeEach(() => {
  vi.clearAllMocks();
  // Distinct notification ids so each email messageKey is unique.
  let n = 0;
  mockPrisma.notification.create.mockImplementation(async () => ({
    id: `notif-${++n}`,
  }));
  mockPrisma.notification.findUnique.mockResolvedValue(null);
  // Recipient email lookup (createNotification) + creator name lookup (notifier)
  // share this mock; each reads only the field it selected.
  mockPrisma.user.findUnique.mockResolvedValue({
    name: "Jordan Lee",
    email: "recipient@test.com",
  });
  mockEnqueueEmail.mockResolvedValue(undefined);
});

describe("notifyEditorsVideoHandedOff", () => {
  it("appends the hand-off note to the body; no note keeps the body byte-identical", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([{ editorUserId: "editor-1" }]);
    const base = {
      creatorUserId: "creator-1",
      postId: "post-n",
      videoLabel: "Gym vlog",
      editorUserId: "editor-1",
    };

    await notifyEditorsVideoHandedOff(base);
    await notifyEditorsVideoHandedOff({ ...base, postId: "post-n2", note: "   " });
    await notifyEditorsVideoHandedOff({ ...base, postId: "post-n3", note: "  Cut the intro.  " });

    const bodies = createdMessages().map((m) => m.body);
    expect(bodies[0]).toBe('Jordan Lee handed off "Gym vlog" for editing.');
    expect(bodies[1]).toBe(bodies[0]);
    expect(bodies[2]).toBe('Jordan Lee handed off "Gym vlog" for editing. Notes: Cut the intro.');
  });

  it("the legacy fan-out (no named editor) never carries the note text", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([
      { editorUserId: "editor-1" },
      { editorUserId: "editor-2" },
    ]);
    await notifyEditorsVideoHandedOff({
      creatorUserId: "creator-1",
      postId: "post-l",
      videoLabel: "Gym vlog",
      editorUserId: null,
      note: "Secret brief for one editor",
    });
    const msgs = createdMessages();
    expect(msgs).toHaveLength(2);
    for (const m of msgs) {
      expect(m.body).toBe('Jordan Lee handed off "Gym vlog" for editing.');
      expect(m.dedupeKey).toBe(`editor-handoff:post-l:${m.userId}`);
    }
  });

  it("folds a hash of the note into the dedupe key: same note dedupes, a new note notifies, no note is unchanged", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([{ editorUserId: "editor-1" }]);
    const base = {
      creatorUserId: "creator-1",
      postId: "post-d",
      videoLabel: "Gym vlog",
      editorUserId: "editor-1",
    };
    await notifyEditorsVideoHandedOff({ ...base, note: "Cut the intro." });
    await notifyEditorsVideoHandedOff({ ...base, note: "  Cut the intro.  " });
    await notifyEditorsVideoHandedOff({ ...base, note: "Keep the intro." });
    await notifyEditorsVideoHandedOff(base);
    const keys = createdMessages().map((m) => m.dedupeKey);
    expect(keys[0]).toMatch(/^editor-handoff:post-d:editor-1:n:[0-9a-f]{12}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(keys[2]).toMatch(/^editor-handoff:post-d:editor-1:n:[0-9a-f]{12}$/);
    expect(keys[3]).toBe("editor-handoff:post-d:editor-1");
  });

  it("notifies ONLY the creator's assigned editor — not other editors, not the creator, and no earnings", async () => {
    // The creator has exactly one assigned editor. `findMany` is scoped to the
    // creator, so editors of OTHER creators are never in scope.
    mockPrisma.editorAssignment.findMany.mockResolvedValue([
      { editorUserId: "editor-1" },
    ]);

    await notifyEditorsVideoHandedOff({
      creatorUserId: "creator-1",
      postId: "post-1",
      videoLabel: "Summer haul recap",
    });

    // IDOR: resolution is scoped to the SERVER-supplied creator id.
    expect(mockPrisma.editorAssignment.findMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
      select: { editorUserId: true },
    });

    // Exactly one notification — to the assigned editor.
    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(1);
    const msgs = createdMessages();
    expect(msgs[0]).toMatchObject({
      userId: "editor-1",
      type: "EDITOR_VIDEO_HANDOFF",
      linkUrl: "/editor",
      dedupeKey: "editor-handoff:post-1:editor-1",
    });

    // The CREATOR is never a recipient (no self-notification).
    expect(msgs.some((m) => m.userId === "creator-1")).toBe(false);
    // No OTHER editor is notified.
    expect(msgs.some((m) => m.userId === "editor-2")).toBe(false);

    // MONEY-SAFETY: nothing money-shaped in title or body.
    expect(msgs[0].title).not.toMatch(MONEY);
    expect(msgs[0].body).not.toMatch(MONEY);
    expect(msgs[0].body).toContain("Jordan Lee");
    expect(msgs[0].body).toContain("Summer haul recap");

    // An email was enqueued with an ABSOLUTE link into the editor workspace.
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const email = mockEnqueueEmail.mock.calls[0][0];
    expect(email.to).toBe("recipient@test.com");
    expect(email.messageKey).toBe("notify-notif-1");
    expect(email.html).toContain("https://app.test.com/editor");
    expect(email.html).not.toMatch(MONEY);
  });

  it("tells ONLY the editor the creator picked, when the send names one", async () => {
    // A creator can hold assignments in several orgs at once. Telling every
    // assigned editor put Brand A footage in front of Community B's editor.
    // The picked editor is already verified as assigned by the route
    // (`isEditorAssignedToCreator`); `creatorUserId` keeps the query safe here.
    mockPrisma.editorAssignment.findMany.mockResolvedValue([
      { editorUserId: "editor-2" },
    ]);

    await notifyEditorsVideoHandedOff({
      creatorUserId: "creator-1",
      postId: "post-7",
      videoLabel: "Gym vlog",
      editorUserId: "editor-2",
    });

    expect(mockPrisma.editorAssignment.findMany).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1", editorUserId: "editor-2" },
      select: { editorUserId: true },
    });
    const msgs = createdMessages();
    expect(msgs).toHaveLength(1);
    expect(msgs[0].userId).toBe("editor-2");
  });

  it("fans out to EVERY assigned editor with a per-editor dedupeKey (no collision)", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([
      { editorUserId: "editor-1" },
      { editorUserId: "editor-2" },
    ]);

    await notifyEditorsVideoHandedOff({
      creatorUserId: "creator-1",
      postId: "post-9",
      videoLabel: "Q&A",
    });

    const msgs = createdMessages();
    expect(msgs).toHaveLength(2);
    expect(msgs.map((m) => m.userId).sort()).toEqual(["editor-1", "editor-2"]);
    // Distinct dedupeKeys → the 2nd editor never P2002-collides with the 1st.
    expect(msgs.map((m) => m.dedupeKey).sort()).toEqual([
      "editor-handoff:post-9:editor-1",
      "editor-handoff:post-9:editor-2",
    ]);
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(2);
    msgs.forEach((m) => expect(m.body).not.toMatch(MONEY));
  });

  it("notifies NO ONE and does not throw when the creator has no assigned editor", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([]);

    await expect(
      notifyEditorsVideoHandedOff({
        creatorUserId: "creator-lonely",
        postId: "post-1",
        videoLabel: "solo",
      }),
    ).resolves.toBeUndefined();

    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
  });

  it("falls back to a neutral, money-free label when the video has no description", async () => {
    mockPrisma.editorAssignment.findMany.mockResolvedValue([
      { editorUserId: "editor-1" },
    ]);

    await notifyEditorsVideoHandedOff({
      creatorUserId: "creator-1",
      postId: "post-1",
      videoLabel: "   ",
    });

    const [msg] = createdMessages();
    expect(msg.body).toContain("a video");
    expect(msg.body).not.toMatch(MONEY);
  });
});

describe("notifyVaVideoScheduled", () => {
  it("notifies ONLY the creator's assigned VA — not the creator, and no earnings", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });

    await notifyVaVideoScheduled({
      creatorUserId: "creator-1",
      postId: "post-1",
      videoLabel: "Summer haul recap",
    });

    // IDOR: resolved from the server-supplied creator id (unique VA per creator).
    expect(mockPrisma.vaAssignment.findUnique).toHaveBeenCalledWith({
      where: { creatorUserId: "creator-1" },
      select: { vaUserId: true },
    });

    expect(mockPrisma.notification.create).toHaveBeenCalledTimes(1);
    const [msg] = createdMessages();
    expect(msg).toMatchObject({
      userId: "va-1",
      type: "VA_VIDEO_SCHEDULED",
      linkUrl: "/va",
      dedupeKey: "va-scheduled:post-1",
    });

    // The creator is never notified; no other VA is notified.
    expect(msg.userId).not.toBe("creator-1");
    expect(msg.userId).not.toBe("va-2");

    // MONEY-SAFETY.
    expect(msg.title).not.toMatch(MONEY);
    expect(msg.body).not.toMatch(MONEY);

    // Absolute email link into the VA workspace.
    expect(mockEnqueueEmail).toHaveBeenCalledTimes(1);
    const email = mockEnqueueEmail.mock.calls[0][0];
    expect(email.messageKey).toBe("notify-notif-1");
    expect(email.html).toContain("https://app.test.com/va");
    expect(email.html).not.toMatch(MONEY);
  });

  it("notifies NO ONE and does not throw when the creator has no assigned VA", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue(null);

    await expect(
      notifyVaVideoScheduled({
        creatorUserId: "creator-no-va",
        postId: "post-1",
        videoLabel: "solo",
      }),
    ).resolves.toBeUndefined();

    expect(mockPrisma.notification.create).not.toHaveBeenCalled();
    expect(mockEnqueueEmail).not.toHaveBeenCalled();
    // We never even look up the creator's name when there's no VA to notify.
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("uses a once-per-post dedupeKey so a reschedule can't re-spam the VA", async () => {
    mockPrisma.vaAssignment.findUnique.mockResolvedValue({ vaUserId: "va-1" });

    await notifyVaVideoScheduled({
      creatorUserId: "creator-1",
      postId: "post-42",
      videoLabel: "clip",
    });

    const [msg] = createdMessages();
    // The dedupeKey is keyed ONLY on the post (not on time / attempt), so the
    // Notification @unique(dedupeKey) collapses a later reschedule to a no-op.
    expect(msg.dedupeKey).toBe("va-scheduled:post-42");
  });
});
