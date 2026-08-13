/**
 * Bug C8, second half — the settlement effects (auto-link + creator email +
 * in-app notification) now live behind ONE helper that both the publish job and
 * the recovery recompute call.
 *
 * The two properties that matter:
 *   1. an UNSETTLED post (finalStatus PUBLISHING) sends NOTHING — that is the
 *      premature "your post failed" email this whole cluster is about; and
 *   2. the recovery recompute, which is now the tick that settles a deferred
 *      post, actually notifies — otherwise fixing (1) would trade a wrong email
 *      for no email at all, and a post whose LAST target the sweep resolves to
 *      FAILED would never be reported failed to the creator.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const sent = vi.hoisted(() => ({
  failureEmails: [] as string[],
  successEmails: [] as string[],
  publishedNotifications: [] as Array<Record<string, unknown>>,
  failedNotifications: [] as Array<Record<string, unknown>>,
  links: [] as string[],
  post: null as any,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findUnique: async () => sent.post },
  },
}));

vi.mock("@/lib/notifications", () => ({
  sendFailureEmail: async (_to: string, id: string) => {
    sent.failureEmails.push(id);
  },
  sendPostSuccessEmail: async (_to: string, id: string) => {
    sent.successEmails.push(id);
  },
}));

vi.mock("@/lib/notification-service", () => ({
  notifyPostPublished: async (p: Record<string, unknown>) => {
    sent.publishedNotifications.push(p);
    return { ok: true };
  },
  notifyPostFailed: async (p: Record<string, unknown>) => {
    sent.failedNotifications.push(p);
    return { ok: true };
  },
}));

vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: async (_userId: string, id: string) => {
    sent.links.push(id);
    return { linked: 0 };
  },
}));

import { runPublishOutcomeEffects } from "@/lib/posts/publish-outcome-effects";
import { derivePublishStatus } from "@/lib/posts/publish-summary";

function seedPost(
  targets: Array<{ status: string; platform?: string; provider?: string }>,
) {
  sent.post = {
    userId: "u_1",
    user: {
      email: "creator@example.com",
      name: "Dana Creator",
      emailOnPostFailure: true,
      emailOnPostSuccess: true,
    },
    targets: targets.map((t, i) => ({
      id: `pt_${i}`,
      status: t.status,
      platformPostId: t.status === "PUBLISHED" ? `live_${i}` : null,
      connectedAccount: {
        platform: t.platform ?? "TIKTOK",
        username: `acct_${i}`,
        provider: t.provider ?? "META_DIRECT",
      },
    })),
  };
}

beforeEach(() => {
  sent.failureEmails = [];
  sent.successEmails = [];
  sent.publishedNotifications = [];
  sent.failedNotifications = [];
  sent.links = [];
  sent.post = null;
});

/**
 * The end-to-end shape of C8, composed exactly as worker/index.ts composes it:
 * a fresh PostTarget tally → `derivePublishStatus` → `runPublishOutcomeEffects`.
 * This is the assertion that actually pins the creator-visible bug, because the
 * suppression comes from the STATUS the ladder returns, not from a defensive
 * guard inside the effects.
 */
describe("publish job pipeline: tally → status → effects (C8)", () => {
  it("a PFM batch that published 2 of 3 and deferred the third emails NOTHING", async () => {
    seedPost([
      { status: "PUBLISHED" },
      { status: "PUBLISHED" },
      { status: "PUBLISHING" },
    ]);

    const finalStatus = derivePublishStatus({
      total: 3,
      published: 2,
      failed: 0,
      cancelled: 0,
      stillProcessing: 1,
    });
    await runPublishOutcomeEffects("sp_1", finalStatus);

    expect(finalStatus).toBe("PUBLISHING");
    expect(sent.failureEmails).toEqual([]);
    expect(sent.failedNotifications).toEqual([]);
  });

  it("and when the reconciliation cron settles that third target, the SAME pipeline sends the success email instead", async () => {
    seedPost([
      { status: "PUBLISHED" },
      { status: "PUBLISHED" },
      { status: "PUBLISHED" },
    ]);

    const finalStatus = derivePublishStatus({
      total: 3,
      published: 3,
      failed: 0,
      cancelled: 0,
      stillProcessing: 0,
    });
    await runPublishOutcomeEffects("sp_1", finalStatus);

    expect(finalStatus).toBe("PUBLISHED");
    expect(sent.successEmails).toEqual(["sp_1"]);
    expect(sent.failureEmails).toEqual([]);
  });
});

describe("runPublishOutcomeEffects — an unsettled post notifies nothing (C8)", () => {
  it("sends no email and no notification while a target is still in flight", async () => {
    seedPost([{ status: "PUBLISHED" }, { status: "PUBLISHING" }]);

    await runPublishOutcomeEffects("sp_1", "PUBLISHING");

    expect(sent.failureEmails).toEqual([]);
    expect(sent.successEmails).toEqual([]);
    expect(sent.failedNotifications).toEqual([]);
    expect(sent.publishedNotifications).toEqual([]);
    expect(sent.links).toEqual([]);
  });
});

describe("runPublishOutcomeEffects — settled outcomes", () => {
  it("emails + notifies failure on a settled PARTIALLY_PUBLISHED post", async () => {
    seedPost([{ status: "PUBLISHED" }, { status: "FAILED" }]);

    await runPublishOutcomeEffects("sp_1", "PARTIALLY_PUBLISHED");

    expect(sent.failureEmails).toEqual(["sp_1"]);
    expect(sent.failedNotifications[0]).toMatchObject({
      partial: true,
      dedupeKey: "post-failed:sp_1",
    });
  });

  it("emails + notifies success when everything went live — the correction the recovery recompute previously never sent", async () => {
    seedPost([{ status: "PUBLISHED" }, { status: "PUBLISHED" }]);

    await runPublishOutcomeEffects("sp_1", "PUBLISHED");

    expect(sent.successEmails).toEqual(["sp_1"]);
    expect(sent.failureEmails).toEqual([]);
    expect(sent.publishedNotifications[0]).toMatchObject({
      dedupeKey: "post-published:sp_1",
    });
  });

  it("reports a fully-FAILED post — the case the publish job could not report because it had correctly exited at PUBLISHING", async () => {
    seedPost([{ status: "FAILED" }]);

    await runPublishOutcomeEffects("sp_1", "FAILED");

    expect(sent.failureEmails).toEqual(["sp_1"]);
    expect(sent.failedNotifications[0]).toMatchObject({ partial: false });
  });

  it("auto-links only once 2+ targets are live", async () => {
    seedPost([{ status: "PUBLISHED" }, { status: "PUBLISHED" }]);
    await runPublishOutcomeEffects("sp_1", "PUBLISHED");
    expect(sent.links).toEqual(["sp_1"]);

    sent.links = [];
    seedPost([{ status: "PUBLISHED" }, { status: "FAILED" }]);
    await runPublishOutcomeEffects("sp_1", "PARTIALLY_PUBLISHED");
    expect(sent.links).toEqual([]);
  });

  it("stays silent on CANCELLED (nothing went live and nothing failed) and never throws when the post is gone", async () => {
    seedPost([{ status: "CANCELLED" }]);
    await runPublishOutcomeEffects("sp_1", "CANCELLED");
    expect(sent.failureEmails).toEqual([]);
    expect(sent.successEmails).toEqual([]);

    sent.post = null;
    await expect(
      runPublishOutcomeEffects("sp_missing", "PUBLISHED"),
    ).resolves.toBeUndefined();
  });

  it("honours the per-channel email opt-outs while still writing the in-app row", async () => {
    seedPost([{ status: "FAILED" }]);
    sent.post.user.emailOnPostFailure = false;

    await runPublishOutcomeEffects("sp_1", "FAILED");

    expect(sent.failureEmails).toEqual([]);
    expect(sent.failedNotifications).toHaveLength(1);
  });
});
