/**
 * THE REMAKE ALERT — and the opt-out that must NOT gate it.
 *
 * `EditorProfile.emailOnNewJobs` gates exactly one sender:
 * `sendEditorJobAvailableEmail`, the fan-out advertising work no editor has
 * taken yet. "Changes requested" is a 1:1 message about a job the recipient
 * ALREADY HOLDS and whose delivery clock has just restarted, which puts it in
 * the same class as claim-confirmed and claim-returned — neither of which
 * consults that flag.
 *
 * ⚠️ WHY THIS IS WORTH A TEST RATHER THAN A COMMENT. Wiring the remake alert to
 * `emailOnNewJobs` is a plausible-looking mistake: the name reads like "editor
 * job emails" and the flag is right there. It would let an editor silently opt
 * out of learning that their delivered work was rejected while the clock on it
 * kept running. That is a product defect a reviewer would have to spot by
 * knowing the flag's true scope; this asserts it instead.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = new Map<string, Record<string, unknown>>();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        rows.get(where.id) ?? null,
      ),
    },
    // Present so an accidental read of the opt-out is a LOUD failure rather
    // than a silent `undefined` that happens to behave correctly today.
    editorProfile: {
      findUnique: vi.fn(async () => {
        throw new Error(
          "the remake alert must not consult EditorProfile.emailOnNewJobs",
        );
      }),
      findFirst: vi.fn(async () => {
        throw new Error(
          "the remake alert must not consult EditorProfile.emailOnNewJobs",
        );
      }),
    },
  },
}));

const notifications: Array<Record<string, unknown>> = [];
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (params: Record<string, unknown>) => {
    notifications.push(params);
    return { ok: true, notificationId: `n_${notifications.length}` };
  }),
}));

const emails: Array<Record<string, unknown>> = [];
vi.mock("@/lib/editor/request-emails", () => ({
  sendEditorRevisionRequestedEmail: vi.fn(async (p: Record<string, unknown>) => {
    emails.push(p);
    return { sent: true };
  }),
  sendEditorClaimConfirmedEmail: vi.fn(async () => ({ sent: true })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true })),
  sendEditorJobAvailableEmail: vi.fn(async () => ({ sent: true })),
  sendCreatorRequestClaimedEmail: vi.fn(async () => ({ sent: true })),
  sendCreatorRequestDeliveredEmail: vi.fn(async () => ({ sent: true })),
  sendCreatorRequestReturnedEmail: vi.fn(async () => ({ sent: true })),
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true })),
  sendCreatorPostHeldEmail: vi.fn(async () => ({ sent: true })),
  sendCreatorPostRescheduleEmail: vi.fn(async () => ({ sent: true })),
}));

import { notifyEditorRevisionRequested } from "@/lib/editor/notifications";

beforeEach(() => {
  rows.clear();
  notifications.length = 0;
  emails.length = 0;
  vi.clearAllMocks();
  rows.set("req_1", {
    title: "Gym reel",
    caption: null,
    creatorUserId: "creator_1",
    creator: { name: "Jamie Creator" },
  });
});

describe("notifyEditorRevisionRequested", () => {
  it("tells the editor, carrying the creator's own words", async () => {
    const ok = await notifyEditorRevisionRequested("req_1", "editor_1", {
      revisionNumber: 1,
      note: "Cut the last 3 seconds.",
      deliveryDeadlineAt: new Date("2026-08-20T00:00:00Z"),
    });

    expect(ok).toBe(true);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({
      userId: "editor_1",
      type: "EDITOR_REVISION_REQUESTED",
      // The generic email shell stays OFF; the real template is sent below it.
      skipEmail: true,
    });
    // The editor can act without opening anything.
    expect(String(notifications[0]!.body)).toContain("Cut the last 3 seconds.");
  });

  it("does NOT consult emailOnNewJobs (the mocks throw if it tries)", async () => {
    const ok = await notifyEditorRevisionRequested("req_1", "editor_1", {
      revisionNumber: 1,
      note: "Again please.",
      deliveryDeadlineAt: null,
    });
    // A green result IS the assertion: reading the profile throws.
    expect(ok).toBe(true);
    expect(emails).toHaveLength(1);
  });

  it("sends a fresh alert for EVERY round, because rounds are unlimited", async () => {
    for (const n of [1, 2, 3]) {
      await notifyEditorRevisionRequested("req_1", "editor_1", {
        revisionNumber: n,
        note: `Round ${n}`,
        deliveryDeadlineAt: null,
      });
    }
    // Keying on the request alone would deliver round 1 and dedupe the rest
    // away, which is exactly the bug an unlimited loop invites.
    const keys = notifications.map((n) => n.dedupeKey);
    expect(new Set(keys).size).toBe(3);
    for (const n of [1, 2, 3]) {
      expect(keys).toContain(`editor-revision-requested:req_1:${n}`);
    }
    expect(emails).toHaveLength(3);
  });

  it("is a quiet no-op when the editor account was deleted", async () => {
    // `EditRequest.editor` is SetNull, so this is a real state, not an error.
    const ok = await notifyEditorRevisionRequested("req_1", null, {
      revisionNumber: 1,
      note: "Anyone there?",
      deliveryDeadlineAt: null,
    });
    expect(ok).toBe(false);
    expect(notifications).toHaveLength(0);
    expect(emails).toHaveLength(0);
  });

  it("never invents a message for a request that does not exist", async () => {
    const ok = await notifyEditorRevisionRequested("gone", "editor_1", {
      revisionNumber: 1,
      note: "Hello?",
      deliveryDeadlineAt: null,
    });
    expect(ok).toBe(false);
    expect(notifications).toHaveLength(0);
  });
});
