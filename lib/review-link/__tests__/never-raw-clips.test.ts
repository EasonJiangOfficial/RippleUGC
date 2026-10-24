/**
 * AN ORG REVIEWER NEVER SEES RAW CLIPS.
 *
 * Owner, 2026-08-19, verbatim: "why are you talking about org seeing raw clips,
 * the org never sees raw clips, they dont approve raw clips, the org only cares
 * about the final videos".
 *
 * THE DEFECT THESE TESTS PIN. `ScheduledPost.videoId` is the column the entire
 * review-link stack points a reviewer at, and during the editing round trip it
 * holds the creator's RAW CLIPS:
 *
 *   - HAND_OFF writes the raw clips to `videoId` and sets `creativePhase` to
 *     EDITING (lib/footage/workflow.ts);
 *   - the editor's FINISH writes the finished cut to `editedVideoId` and moves
 *     the phase to FEEDBACK, leaving `videoId` STILL on the raw clips
 *     (app/api/editor/videos/[id]/route.ts).
 *
 * Before this change `publicReviewLinkAllowed` asked only "is `videoId`
 * non-null?", so both windows minted a link AND served the raw footage through
 * it. Every test below fails against that gate.
 *
 * The fix reuses `editorHoldReason` — the SAME predicate the publish path uses
 * to refuse to post raw clips to a live account — so "may we publish this?" and
 * "may we show this to a reviewer?" cannot disagree.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const state = { rows: [] as Record<string, unknown>[] };
  const find = (where: Record<string, unknown>) =>
    state.rows.find((r) =>
      Object.entries(where).every(([k, v]) => r[k] === v),
    ) ?? null;

  const prisma = {
    scheduledPost: {
      // Serves BOTH lookups the stack performs: `{ id }` (auto-mint) and
      // `{ reviewPublicId }` (resolveReviewLink). One mock, so a test can mint
      // a token and then resolve that exact token end to end.
      findUnique: vi.fn(async (args: { where: Record<string, unknown> }) => {
        const row = find(args.where);
        return row ? { ...row } : null;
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
  return { state, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));

import { syncReviewLinkForPost } from "@/lib/review-link/auto-mint";
import { resolveReviewLink } from "@/lib/review-link/resolve";
import {
  availableActionsFor,
  toPublicReviewView,
} from "@/lib/review-link/public-view";

const NOW = new Date("2026-08-19T12:00:00.000Z");
const LIVE = new Date("2026-08-24T12:00:00.000Z");

const RAW = "vid_raw_clips";
const CUT = "vid_finished_cut";

/**
 * A row in the shape both `syncReviewLinkForPost` and `resolveReviewLink`
 * select. Defaults describe a FINISHED, link-eligible post so every unhappy
 * case below is one explicit override away.
 */
function row(over: Record<string, unknown> = {}) {
  return {
    id: "post_1",
    status: "PENDING_APPROVAL",
    scheduledAt: LIVE,
    publishJobId: null,
    description: "Finished cut",
    videoId: CUT,
    creativePhase: "NOT_STARTED",
    editedVideoId: null,
    // Reason 3 of the hold, added 2026-09-05. Empty = no editing job, which is
    // what makes this default row an ordinary finished post.
    plannedEditRequests: [],
    rejectionReason: null,
    reviewFeedback: null,
    reviewDecidedVia: null,
    autoFeedbackOverride: null,
    reviewPublicId: null,
    reviewLinkVideoId: null,
    reviewLinkCreatedAt: null,
    reviewLinkExpiresAt: null,
    reviewLinkRevokedAt: null,
    user: { name: "Ada", reviewLinksDisabled: false },
    campaign: {
      name: "Spring",
      brandId: "brand_1",
      approvalMode: "ON_SITE",
      requireApproval: true,
      // The brand's forced approval is what keeps this link alive
      // (owner 2026-10-23: no link unless approval is on).
      brand: { orgType: "BRAND" },
    },
    video: { storagePath: "cut.mp4", thumbnailPath: null },
    ...over,
  };
}

/** Force a live token onto a row WITHOUT going through the gate. */
function withLiveToken(over: Record<string, unknown> = {}) {
  return row({
    reviewPublicId: "b".repeat(32),
    reviewLinkVideoId: RAW,
    reviewLinkCreatedAt: NOW,
    reviewLinkExpiresAt: LIVE,
    ...over,
  });
}

beforeEach(() => {
  h.state.rows = [];
  vi.clearAllMocks();
});

describe("a post OUT AT AN EDITOR never exposes the raw clips", () => {
  it("mints no link while the row is out at the editor", async () => {
    // HAND_OFF: raw clips in `videoId`, the claim clock running, nothing back
    // yet. The clock, not the Editing column, is the job (2026-10-13).
    h.state.rows = [row({ videoId: RAW, creativePhase: "EDITING", editClaimDueAt: NOW })];

    const result = await syncReviewLinkForPost("post_1", NOW);

    expect(result.outcome).toBe("SKIPPED_RAW_FOOTAGE");
    expect(result.token).toBeNull();
    expect(h.state.rows[0].reviewPublicId).toBeNull();
  });

  it("an ALREADY-MINTED link stops serving the moment the row goes out to an editor", async () => {
    // This is the live-defect case: the link was minted legitimately, then the
    // creator handed the row to an editor. The gate is re-evaluated per
    // request, so no revocation sweep is needed for the link to go dark.
    h.state.rows = [
      withLiveToken({ videoId: RAW, creativePhase: "EDITING", editClaimDueAt: NOW }),
    ];

    const resolved = await resolveReviewLink("b".repeat(32), NOW);

    expect(resolved.kind).toBe("UNAVAILABLE");
    // NOT_ENABLED would tell the reviewer somebody switched the link off.
    // Nobody did. The honest answer is "there is no final cut yet".
    expect(resolved).toEqual({ kind: "UNAVAILABLE", state: "NOT_READY" });
    // The decisive assertion: no row escaped, so nothing downstream can
    // serialize `row.video` — the raw clips are structurally unreachable.
    expect("row" in resolved).toBe(false);
  });
});

describe("a DELIVERED BUT UNACCEPTED cut never exposes the raw clips", () => {
  it("mints no link while the delivery is unaccepted", async () => {
    // The editor FINISHED: `editedVideoId` is the cut, `videoId` is STILL raw.
    h.state.rows = [
      row({ videoId: RAW, editedVideoId: CUT, creativePhase: "FEEDBACK" }),
    ];

    const result = await syncReviewLinkForPost("post_1", NOW);

    expect(result.outcome).toBe("SKIPPED_RAW_FOOTAGE");
    expect(h.state.rows[0].reviewPublicId).toBeNull();
  });

  it("an existing link reports NOT_READY rather than serving the raw cut", async () => {
    h.state.rows = [
      withLiveToken({
        videoId: RAW,
        editedVideoId: CUT,
        creativePhase: "FEEDBACK",
      }),
    ];

    expect(await resolveReviewLink("b".repeat(32), NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "NOT_READY",
    });
  });
});

describe("a post with NO video at all is still refused, and differently", () => {
  it("reports NOT_ENABLED, not NOT_READY — nothing is in editing", async () => {
    // The two refusals must stay distinguishable: "no video was ever attached"
    // is a different sentence to the reviewer than "the edit is not finished".
    h.state.rows = [
      withLiveToken({ videoId: null, video: null, creativePhase: "NOT_STARTED" }),
    ];

    expect(await resolveReviewLink("b".repeat(32), NOW)).toEqual({
      kind: "UNAVAILABLE",
      state: "NOT_ENABLED",
    });
  });
});

describe("a FINISHED video gets a link automatically, and it is actionable", () => {
  it("mints on its own — no click, no opt-in", async () => {
    h.state.rows = [row()];

    const result = await syncReviewLinkForPost("post_1", NOW);

    expect(result.outcome).toBe("MINTED");
    expect(result.token).toMatch(/^[0-9a-f]{32}$/);
    expect(h.state.rows[0].reviewLinkVideoId).toBe(CUT);
  });

  it("that minted link resolves, and offers the org APPROVE and DENY", async () => {
    h.state.rows = [row()];
    const minted = await syncReviewLinkForPost("post_1", NOW);

    const resolved = await resolveReviewLink(minted.token!, NOW);
    expect(resolved.kind).toBe("OK");
    if (resolved.kind !== "OK") throw new Error("unreachable");

    // The org reviews the FINISHED cut. Asserted on the storage path the
    // projection reads rather than the rendered CDN URL, which depends on
    // storage env this unit test deliberately does not configure.
    expect(resolved.row.videoId).toBe(CUT);
    expect(resolved.row.video?.storagePath).toBe("cut.mp4");

    const view = toPublicReviewView(resolved.row, NOW);

    // ...and can decide either way through the link. `availableActions` is
    // what the page renders its two buttons from.
    expect(view.status).toBe("PENDING");
    expect(view.availableActions).toContain("APPROVE");
    expect(view.availableActions).toContain("DENY");
    expect(availableActionsFor(view.status)).toEqual(view.availableActions);
  });
});

describe("accepting the editor's cut points the link at the DELIVERED video", () => {
  it("rotates the token onto the finished cut, never leaving it on the raw clips", async () => {
    // Before: delivered but unaccepted, and carrying a stale token that was
    // minted against the RAW clips (exactly what production rows look like).
    h.state.rows = [
      withLiveToken({
        videoId: RAW,
        editedVideoId: CUT,
        creativePhase: "FEEDBACK",
      }),
    ];
    const stale = h.state.rows[0].reviewPublicId as string;

    // Held while unaccepted.
    expect((await syncReviewLinkForPost("post_1", NOW)).outcome).toBe(
      "SKIPPED_RAW_FOOTAGE",
    );

    // The creator presses "Use this video" — a plain PATCH { videoId }, which
    // `app/api/posts/[id]/route.ts` already follows with an auto-mint sync.
    h.state.rows[0].videoId = CUT;

    const after = await syncReviewLinkForPost("post_1", NOW);

    expect(after.outcome).toBe("ROTATED");
    expect(after.token).not.toBe(stale);
    // The identity column is the proof the link now belongs to the DELIVERED
    // cut. Asserting only "a token exists" would pass on the broken behaviour.
    expect(h.state.rows[0].reviewLinkVideoId).toBe(CUT);
    expect(h.state.rows[0].reviewLinkVideoId).not.toBe(RAW);
  });
});

describe("the token is a capability, not an identifier", () => {
  it("is not derivable from the post id", async () => {
    // A token any holder of a post id could compute would make every link
    // public to anyone who has ever seen a post id. Two rows with KNOWN,
    // adjacent ids must produce tokens with no relationship to them.
    h.state.rows = [row({ id: "post_1" }), row({ id: "post_2" })];

    const a = (await syncReviewLinkForPost("post_1", NOW)).token!;
    const b = (await syncReviewLinkForPost("post_2", NOW)).token!;

    expect(a).not.toBe(b);
    for (const [id, token] of [
      ["post_1", a],
      ["post_2", b],
    ] as const) {
      expect(token).not.toContain(id);
      // 128 bits of CSPRNG, hex-encoded — the Portfolio.publicId precedent.
      expect(token).toMatch(/^[0-9a-f]{32}$/);
      expect(Buffer.from(id).toString("hex")).not.toBe(token);
    }
  });

  it("re-minting the same post yields a different token", async () => {
    // Same input, different output: proof there is no deterministic derivation
    // from the row at all.
    h.state.rows = [row()];
    const first = (await syncReviewLinkForPost("post_1", NOW)).token!;

    h.state.rows[0].reviewLinkExpiresAt = new Date("2026-08-01T00:00:00.000Z");
    const second = (await syncReviewLinkForPost("post_1", NOW)).token!;

    expect(second).not.toBe(first);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE THIRD WINDOW — THE RIPPLE POOL (editing-assignment-14, review 2026-09-05)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The two windows above are the NAMED-editor rail, and both are visible on the
 * post: HAND_OFF moves `creativePhase` to EDITING, the delivery writes
 * `editedVideoId`. The RIPPLE POOL rail deliberately moves NEITHER — the send
 * panel's `PATCH /api/posts/[id]` HAND_OFF `ripple:pool` arm creates the
 * EditRequest, charges 4 credits and returns with `creativePhase` unchanged at
 * FILMING.
 *
 * So a pool row looks EXACTLY like an ordinary finished post to a gate that
 * reads only those two columns: `rawFootageOnly` answered `false`, with no type
 * error and no failing test, and a brand could review and APPROVE the creator's
 * raw clips while the paid cut was being made. That is the owner's rule broken
 * on the rail he had just added — "the org never sees raw clips, they dont
 * approve raw clips, the org only cares about the final videos".
 *
 * The fix is the one this file's header already argues for: the gate asks
 * `editorHoldReason` the WHOLE question, so "may we publish this?" and "may we
 * show this to a reviewer?" cannot disagree. `plannedEditRequests` is REQUIRED
 * on `ReviewLinkEligibilityInput` so a future caller cannot fail open past it.
 */
describe("a post whose PAID Ripple-pool edit is out never exposes the raw clips", () => {
  for (const status of ["AVAILABLE", "CLAIMED"] as const) {
    it(`mints no link while the pool job is ${status}`, async () => {
      h.state.rows = [
        row({
          videoId: RAW,
          // ⛳ Both columns the older windows key on are INNOCENT here.
          creativePhase: "FILMING",
          editedVideoId: null,
          plannedEditRequests: [{ id: "req_1", status }],
        }),
      ];

      const result = await syncReviewLinkForPost("post_1", NOW);

      expect(result.outcome).toBe("SKIPPED_RAW_FOOTAGE");
      expect(result.token).toBeNull();
      expect(h.state.rows[0].reviewPublicId).toBeNull();
    });
  }

  it("an ALREADY-MINTED link goes dark the moment the clips go to the pool", async () => {
    h.state.rows = [
      withLiveToken({
        videoId: RAW,
        creativePhase: "FILMING",
        editedVideoId: null,
        plannedEditRequests: [{ id: "req_1", status: "CLAIMED" }],
      }),
    ];

    const resolved = await resolveReviewLink("b".repeat(32), NOW);

    expect(resolved.kind).toBe("UNAVAILABLE");
    // NOT_READY, not NOT_ENABLED: "the final cut isn't ready" and "the link was
    // switched off" are different sentences and the reviewer gets the true one.
    expect(resolved).toMatchObject({ state: "NOT_READY" });
  });

  it("serves again once the job is CANCELLED and the row is the creator's own", async () => {
    // The anti-stranding half. A refunded job holds nothing, so the post is an
    // ordinary finished post again and its link works.
    h.state.rows = [
      withLiveToken({
        videoId: CUT,
        creativePhase: "FILMING",
        editedVideoId: null,
        reviewLinkVideoId: CUT,
        plannedEditRequests: [{ id: "req_1", status: "CANCELLED" }],
      }),
    ];

    const resolved = await resolveReviewLink("b".repeat(32), NOW);

    expect(resolved.kind).toBe("OK");
  });
});
