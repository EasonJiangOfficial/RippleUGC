/**
 * Money-backwards notifications: creators and editors are told when pay moves.
 *
 * Focused on the 2026-08-15 gaps — withdraw receipt, forfeit copy, late-choice
 * grace note. Transport is mocked; copy is asserted as strings.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => ({
  calls: [] as Array<{
    userId: string;
    type: string;
    title: string;
    body: string;
    skipEmail?: boolean;
  }>,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    editRequest: { findUnique: vi.fn(async () => ({ scheduledPostId: "p1" })) },
  },
}));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (params: Record<string, unknown>) => {
    notify.calls.push(params as never);
    return { ok: true, notificationId: "n1" };
  }),
}));
vi.mock("@/lib/editor/request-emails", () => ({
  sendCreatorRequestCancelledEmail: vi.fn(async () => ({ sent: true, deduped: false })),
  sendEditorClaimReturnedEmail: vi.fn(async () => ({ sent: true, deduped: false })),
}));

import {
  notifyCreatorRequestCancelled,
  notifyEditorClaimReturned,
} from "@/lib/editor/notifications";
import {
  LATE_CHOICE_COPY,
  lateChoiceIgnoredNote,
} from "@/lib/editor/creator-request-state-meta";
import {
  buildCreatorRequestCancelledEmail,
  buildEditorClaimReturnedEmail,
} from "@/lib/email/editor-marketplace";

beforeEach(() => {
  notify.calls = [];
});

describe("creator withdraw is a third cancel cause, not a timeout reskin", () => {
  it("CREATOR copy names the withdraw and the refund, not a missed claim window", async () => {
    await notifyCreatorRequestCancelled("er_1", "u_creator", 4, "CREATOR");
    expect(notify.calls).toHaveLength(1);
    expect(notify.calls[0].title).toMatch(/withdrawn/i);
    expect(notify.calls[0].body).toMatch(/withdrew/i);
    expect(notify.calls[0].body).toContain("4 credits");
    expect(notify.calls[0].body).not.toMatch(/no editor picked/i);
    expect(notify.calls[0].skipEmail).toBe(true);
  });

  it("a withdrawal that refunded nothing is titled 'Edit request withdrawn' with no credit clause", async () => {
    await notifyCreatorRequestCancelled("er_1", "u_creator", 0, "CREATOR");
    expect(notify.calls[0].title).toBe("Edit request withdrawn");
    expect(notify.calls[0].body).toBe("You withdrew this request before any editor claimed it.");
    expect(notify.calls[0].body).not.toMatch(/credit/i);
  });

  it("a withdrawal that refunded credits keeps 'and refunded' in the title", async () => {
    await notifyCreatorRequestCancelled("er_1", "u_creator", 4, "CREATOR");
    expect(notify.calls[0].title).toBe("Edit request withdrawn, and refunded");
  });

  it("the CREATOR email is a withdraw receipt, not a missed-claim apology", () => {
    const mail = buildCreatorRequestCancelledEmail({
      creatorName: "Ada",
      title: "A cut",
      refundedCredits: 4,
      cause: "CREATOR",
      linkPath: "/posts/p1",
    });
    expect(mail.subject).toMatch(/withdrawn/i);
    expect(mail.html).toMatch(/withdrew/i);
    expect(mail.html).not.toMatch(/no editor picked/i);
  });
});

describe("editor forfeit copy names the money and the cause", () => {
  it("VOLUNTARY, CREATOR_REFUND, CREATOR_REPOOL and CLOCK do not share a title", async () => {
    await notifyEditorClaimReturned("er_1", "ed_1", "A cut", {
      cancelled: false,
      reclaimStamp: 1,
      cause: "VOLUNTARY",
      forfeitedCredits: "3.50",
    });
    await notifyEditorClaimReturned("er_2", "ed_1", "A cut", {
      cancelled: true,
      reclaimStamp: 2,
      cause: "CREATOR_REFUND",
      forfeitedCredits: "3.50",
    });
    await notifyEditorClaimReturned("er_3", "ed_1", "A cut", {
      cancelled: false,
      reclaimStamp: 3,
      cause: "CREATOR_REPOOL",
      forfeitedCredits: "3.50",
    });
    await notifyEditorClaimReturned("er_4", "ed_1", "A cut", {
      cancelled: true,
      reclaimStamp: 4,
      cause: "CLOCK",
      forfeitedCredits: "3.50",
    });
    const titles = notify.calls.map((c) => c.title);
    expect(new Set(titles).size).toBe(4);
    for (const call of notify.calls) {
      expect(call.body).toContain("$3.50");
      expect(call.body).toMatch(/forfeit/i);
    }
  });

  it("the email template states the forfeited amount for every cause", () => {
    for (const cause of ["CLOCK", "CREATOR_REPOOL", "CREATOR_REFUND", "VOLUNTARY"] as const) {
      const mail = buildEditorClaimReturnedEmail({
        editorName: "Sam",
        title: "A cut",
        cancelled: cause === "CREATOR_REFUND" || cause === "CLOCK",
        cause,
        forfeitedCredits: "3.50",
        marketplacePath: "/editor/marketplace",
      });
      expect(mail.html).toMatch(/\$3\.50/);
      expect(mail.html).toMatch(/forfeit/i);
    }
  });
});

describe("late-choice copy is mounted-ready, not just stored", () => {
  it("names both buttons and the auto-cancel backstop", () => {
    expect(LATE_CHOICE_COPY.repool.label).toMatch(/another editor/i);
    expect(LATE_CHOICE_COPY.refund.label).toMatch(/refund/i);
    expect(LATE_CHOICE_COPY.ifIgnored).toMatch(/24 hours/i);
  });

  it("the grace note counts remaining hours from the deadline", () => {
    const now = new Date("2026-08-15T12:00:00Z");
    const due = new Date("2026-08-15T10:00:00Z");
    expect(lateChoiceIgnoredNote(due, now)).toMatch(/in \d+ hours/);
  });
});
