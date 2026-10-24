/**
 * Mint-on-video-attach — the rules the owner named, pinned.
 *
 *   "There should be a new one generated, a new link for that generated, and
 *    immediately the link can be sent to brands to approve the video or deny it"
 *
 * Two of these tests are the whole reason the feature was rebuilt, and neither
 * can pass against the old gate:
 *   - a link is minted with BOTH parties' auto-feedback flags off, and
 *   - a link is minted on a row with no brand-linked campaign.
 *
 * Two more are the rules the brief called out as easy to get wrong:
 *   - re-attaching the SAME video must not churn a URL already in an email, and
 *   - a genuinely DIFFERENT video must rotate the token so a link the brand
 *     holds can never silently start showing a video they were not sent.
 *
 * Runs against a stateful in-memory prisma mock rather than spy call-counts, so
 * "the token did not change" is asserted on the stored row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  id: string;
  videoId: string | null;
  autoFeedbackOverride: boolean | null;
  reviewPublicId: string | null;
  reviewLinkVideoId: string | null;
  reviewLinkCreatedAt: Date | null;
  reviewLinkExpiresAt: Date | null;
  reviewLinkRevokedAt: Date | null;
  user: { reviewLinksDisabled: boolean } | null;
}

const h = vi.hoisted(() => {
  const state = { rows: [] as Record<string, unknown>[] };
  /** Fires BETWEEN the read and the CAS, to model a concurrent writer. */
  const hooks = { afterFindUnique: null as null | (() => void) };

  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        const row = state.rows.find((r) => r.id === args.where.id) ?? null;
        // SNAPSHOT FIRST, then let the rival write. Copying after the hook
        // would hand the caller the post-mutation state and quietly destroy the
        // race being modelled — the CAS would then be tested against a read it
        // never actually performed.
        const snapshot = row ? { ...row } : null;
        hooks.afterFindUnique?.();
        return snapshot;
      }),
      updateMany: vi.fn(
        async (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const matched = state.rows.filter((r) =>
            Object.entries(args.where).every(([k, v]) => r[k] === v),
          );
          for (const row of matched) Object.assign(row, args.data);
          return { count: matched.length };
        },
      ),
    },
  };
  return { state, hooks, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));

import {
  syncReviewLinkForPost,
  syncReviewLinkForPostSafe,
} from "@/lib/review-link/auto-mint";
import { REVIEW_TOKEN_RE, REVIEW_LINK_TTL_MS } from "@/lib/review-link/constants";

const NOW = new Date("2026-07-26T12:00:00.000Z");
const POST_ID = "post_1";
const OLD_TOKEN = "b".repeat(32);

function seed(over: Partial<Row> = {}) {
  const row: Record<string, unknown> = {
    id: POST_ID,
    videoId: "vid_1",
    autoFeedbackOverride: null,
    reviewPublicId: null,
    reviewLinkVideoId: null,
    reviewLinkCreatedAt: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
    user: { reviewLinksDisabled: false },
    // Owner 2026-10-23: a link is minted only while approval is on.
    creatorRequireApproval: true,
    ...over,
  };
  h.state.rows.push(row);
  return row;
}

const stored = () => h.state.rows[0] as unknown as Row;

beforeEach(() => {
  vi.clearAllMocks();
  h.state.rows = [];
  h.hooks.afterFindUnique = null;
});

describe("a video lands on a row → a link exists", () => {
  it("mints with BOTH parties' auto-feedback flags off — the whole point", () => {
    // The removed gate required creator AND brand `autoFeedbackEnabled`, both
    // default false with no writer anywhere, which is why 0 of 3,985 posts ever
    // got a link. Those columns are not even read now; this row carries neither
    // and still gets a token.
    seed();

    return syncReviewLinkForPost(POST_ID, NOW).then((r) => {
      expect(r.outcome).toBe("MINTED");
      expect(r.token).toMatch(REVIEW_TOKEN_RE);
      expect(stored().reviewPublicId).toBe(r.token);
      expect(stored().reviewLinkVideoId).toBe("vid_1");
    });
  });

  it("mints on a row with NO brand-linked campaign (creator's own row)", async () => {
    // The old gate refused every post whose campaign had no brandId — 1,776
    // own-campaign rows and 159 campaign-less rows. The campaign is not
    // consulted at all now; the row below has none.
    seed();
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("MINTED");
  });

  it("stamps a 7-day expiry from the attach", async () => {
    seed();
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.expiresAt!.getTime()).toBe(NOW.getTime() + REVIEW_LINK_TTL_MS);
    expect(stored().reviewLinkCreatedAt).toEqual(NOW);
  });

  it("gives each mint a fresh 128-bit CSPRNG token, never a predictable one", async () => {
    const tokens = new Set<string>();
    for (let i = 0; i < 20; i++) {
      h.state.rows = [];
      seed();
      const r = await syncReviewLinkForPost(POST_ID, NOW);
      expect(r.token).toMatch(REVIEW_TOKEN_RE);
      tokens.add(r.token!);
    }
    expect(tokens.size).toBe(20);
  });
});

describe("a row with no video gets no link", () => {
  it("skips a videoless row and writes nothing", async () => {
    seed({ videoId: null });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r).toEqual({
      outcome: "SKIPPED_NO_VIDEO",
      token: null,
      expiresAt: null,
    });
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(stored().reviewPublicId).toBeNull();
  });

  it("skips a post that no longer exists", async () => {
    const r = await syncReviewLinkForPost("gone", NOW);
    expect(r.outcome).toBe("SKIPPED_GONE");
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });
});

describe("IDEMPOTENCE — the same video must not churn the URL", () => {
  it("re-attaching the SAME video keeps the token, the expiry, and writes nothing", async () => {
    // A re-run of a Drive import, a replayed job, or a second PATCH carrying
    // the same videoId. The brand may already have pasted this URL into an
    // email; rotating it here would break a link nobody touched.
    const expires = new Date(NOW.getTime() + REVIEW_LINK_TTL_MS);
    seed({
      reviewPublicId: OLD_TOKEN,
      reviewLinkVideoId: "vid_1",
      reviewLinkCreatedAt: NOW,
      reviewLinkExpiresAt: expires,
    });

    const later = new Date(NOW.getTime() + 60_000);
    const r = await syncReviewLinkForPost(POST_ID, later);

    expect(r).toEqual({
      outcome: "KEPT",
      token: OLD_TOKEN,
      expiresAt: expires,
    });
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(stored().reviewPublicId).toBe(OLD_TOKEN);
    expect(stored().reviewLinkExpiresAt).toEqual(expires);
  });

  it("is stable across MANY re-runs — exactly one token ever exists", async () => {
    seed();
    const first = await syncReviewLinkForPost(POST_ID, NOW);
    for (let i = 0; i < 5; i++) {
      const again = await syncReviewLinkForPost(POST_ID, NOW);
      expect(again.outcome).toBe("KEPT");
      expect(again.token).toBe(first.token);
    }
    expect(stored().reviewPublicId).toBe(first.token);
  });
});

describe("ROTATION — a DIFFERENT video gets a new link, and the old one dies", () => {
  it("rotates the token when the attached video is replaced", async () => {
    // The owner's "a new link for that generated". The alternative — keeping
    // the token — means a URL the brand already holds silently starts showing a
    // different video than the one they were sent, which is the worse failure.
    seed({
      videoId: "vid_2",
      reviewPublicId: OLD_TOKEN,
      reviewLinkVideoId: "vid_1",
      reviewLinkCreatedAt: NOW,
      reviewLinkExpiresAt: new Date(NOW.getTime() + REVIEW_LINK_TTL_MS),
    });

    const r = await syncReviewLinkForPost(POST_ID, NOW);

    expect(r.outcome).toBe("ROTATED");
    expect(r.token).not.toBe(OLD_TOKEN);
    expect(r.token).toMatch(REVIEW_TOKEN_RE);
    // The OLD token is no longer stored anywhere, so `resolveReviewLink`'s
    // `where: { reviewPublicId: token }` finds no row for it: the previous URL
    // stops resolving. That is the "old one stops working" half of the rule.
    expect(stored().reviewPublicId).toBe(r.token);
    expect(stored().reviewPublicId).not.toBe(OLD_TOKEN);
    expect(stored().reviewLinkVideoId).toBe("vid_2");
  });

  it("survives the detach → re-attach cycle: same video back = KEPT, new video = ROTATED", async () => {
    // A row's videoId genuinely goes null -> set -> null -> set (a VA revision
    // detach then a READY re-attach; a slot-fill claim then rollback). Presence
    // alone cannot tell those apart — only the recorded video identity can.
    seed();
    const first = await syncReviewLinkForPost(POST_ID, NOW);
    expect(first.outcome).toBe("MINTED");

    // Detach (VA revision) — nothing minted, nothing revoked.
    stored().videoId = null;
    expect((await syncReviewLinkForPost(POST_ID, NOW)).outcome).toBe(
      "SKIPPED_NO_VIDEO",
    );
    expect(stored().reviewPublicId).toBe(first.token);

    // The SAME file is re-attached → the brand's URL keeps working.
    stored().videoId = "vid_1";
    const same = await syncReviewLinkForPost(POST_ID, NOW);
    expect(same.outcome).toBe("KEPT");
    expect(same.token).toBe(first.token);

    // The editor re-exports a NEW cut → new link, old one dead.
    stored().videoId = "vid_2";
    const replaced = await syncReviewLinkForPost(POST_ID, NOW);
    expect(replaced.outcome).toBe("ROTATED");
    expect(replaced.token).not.toBe(first.token);
  });

  it("rotates when a token exists with UNKNOWN provenance (null identity)", async () => {
    // Fails toward rotation on purpose: breaking a link is recoverable,
    // showing a reviewer the wrong video is not.
    seed({
      reviewPublicId: OLD_TOKEN,
      reviewLinkVideoId: null,
      reviewLinkExpiresAt: new Date(NOW.getTime() + REVIEW_LINK_TTL_MS),
    });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("ROTATED");
  });

  it("re-mints an EXPIRED link for the same video (a fresh 7 days, a NEW token)", async () => {
    // Never a quiet extension of a dead token: the expired URL stays dead and a
    // new capability is issued, matching `mintReviewLink({ rotate })`.
    seed({
      reviewPublicId: OLD_TOKEN,
      reviewLinkVideoId: "vid_1",
      reviewLinkExpiresAt: new Date(NOW.getTime() - 1),
    });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("ROTATED");
    expect(r.token).not.toBe(OLD_TOKEN);
    expect(r.expiresAt!.getTime()).toBe(NOW.getTime() + REVIEW_LINK_TTL_MS);
  });
});

describe("the kill switches beat the mint", () => {
  it("the PER-POST switch suppresses minting entirely", async () => {
    seed({ autoFeedbackOverride: false });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("SKIPPED_SWITCHED_OFF");
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("the ACCOUNT-WIDE switch suppresses minting entirely", async () => {
    seed({ user: { reviewLinksDisabled: true } });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("SKIPPED_SWITCHED_OFF");
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("a REVOKED link stays revoked while the video is unchanged", async () => {
    // Revocation is a deliberate kill. If re-running an import resurrected it,
    // the off-switch would be decorative.
    seed({
      reviewPublicId: OLD_TOKEN,
      reviewLinkVideoId: "vid_1",
      reviewLinkRevokedAt: NOW,
    });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("SKIPPED_REVOKED");
    expect(stored().reviewLinkRevokedAt).toEqual(NOW);
    expect(stored().reviewPublicId).toBe(OLD_TOKEN);
  });

  it("a genuinely DIFFERENT video after a revocation does get a fresh link", async () => {
    // The revocation was about the video that is no longer on the row. A new
    // artefact is the owner's "a new link for that generated".
    seed({
      videoId: "vid_2",
      reviewPublicId: OLD_TOKEN,
      reviewLinkVideoId: "vid_1",
      reviewLinkRevokedAt: NOW,
    });
    const r = await syncReviewLinkForPost(POST_ID, NOW);
    expect(r.outcome).toBe("ROTATED");
    expect(stored().reviewLinkRevokedAt).toBeNull();
  });
});

describe("concurrency — the CAS is the single winner", () => {
  it("loses cleanly when a rival mints between the read and the write", async () => {
    seed();
    h.hooks.afterFindUnique = () => {
      // A second attach hook wins the race and stores its own token.
      stored().reviewPublicId = OLD_TOKEN;
      stored().reviewLinkVideoId = "vid_1";
      h.hooks.afterFindUnique = null;
    };

    const r = await syncReviewLinkForPost(POST_ID, NOW);

    expect(r.outcome).toBe("SKIPPED_RACE");
    // The winner's token is intact — a loser must never overwrite a token that
    // may already have been handed to a human.
    expect(stored().reviewPublicId).toBe(OLD_TOKEN);
  });

  it("loses cleanly when the video is detached between the read and the write", async () => {
    // Models the slot-fill claim → rollback: `videoId` in the CAS where clause
    // means a rolled-back claim mints nothing.
    seed();
    h.hooks.afterFindUnique = () => {
      stored().videoId = null;
      h.hooks.afterFindUnique = null;
    };

    const r = await syncReviewLinkForPost(POST_ID, NOW);

    expect(r.outcome).toBe("SKIPPED_RACE");
    expect(stored().reviewPublicId).toBeNull();
  });
});

describe("syncReviewLinkForPostSafe — a mint failure never fails the attach", () => {
  it("swallows a database error and logs without a token in the message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.prisma.scheduledPost.findUnique.mockRejectedValueOnce(new Error("boom"));

    await expect(syncReviewLinkForPostSafe(POST_ID)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).not.toMatch(REVIEW_TOKEN_RE);
    warn.mockRestore();
  });

  it("resolves normally on success", async () => {
    seed();
    await expect(syncReviewLinkForPostSafe(POST_ID)).resolves.toBeUndefined();
    expect(stored().reviewPublicId).toMatch(REVIEW_TOKEN_RE);
  });
});
