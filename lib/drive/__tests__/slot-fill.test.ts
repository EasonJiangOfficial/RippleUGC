/**
 * "Drive fills your plan" — TITLE-to-CAPTION slot matching, claiming, and
 * decision helpers (lib/drive/slot-fill.ts).
 *
 * The in-memory store interprets EXACTLY the arg shapes the lib builds
 * (openSlotQueryArgs / claimSlotUpdateArgs), so the where-clause scoping
 * (campaign+user, videoId null, plannable status, optional grace window), the
 * matching tiers (normalized exact, single prefix, ambiguous, none), AND the
 * atomic videoId:null claim guard are all exercised by the same code paths
 * the worker runs against prisma.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { HELD_BOOSTED_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import {
  FILL_GRACE_MS,
  FILL_CANDIDATE_TAKE,
  FILL_CANDIDATE_MAX,
  PLANNABLE_FILL_STATUSES,
  openSlotQueryArgs,
  claimSlotUpdateArgs,
  rollbackSlotClaimArgs,
  normalizeForSlotMatch,
  matchSlotsToFileTitle,
  claimMatchingOpenSlot,
  resolveFillCaption,
  resolveFillHashtags,
  resolveFillSchedule,
  type OpenSlotQueryArgs,
  type ClaimSlotArgs,
  type SlotCandidate,
  type SlotFillStore,
} from "@/lib/drive/slot-fill";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const NOW = new Date("2026-06-14T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

interface FakePost {
  id: string;
  campaignId: string | null;
  userId: string;
  videoId: string | null;
  status: string;
  description: string;
  hashtags: string | null;
  scheduledAt: Date;
  createdAt: Date;
  filledFromDriveAt: Date | null;
  /** The creator's own pre-publish hold; absent behaves as "no hold". */
  creatorRequireApproval?: boolean | null;
  targets: Array<{ id: string }>;
}

function makePost(overrides: Partial<FakePost> = {}): FakePost {
  return {
    id: "post-1",
    campaignId: "camp-1",
    userId: "user-1",
    videoId: null,
    status: "SCHEDULED",
    description: "My planned post",
    hashtags: null,
    scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    createdAt: new Date(NOW.getTime() - 24 * HOUR),
    filledFromDriveAt: null,
    targets: [],
    ...overrides,
  };
}

/**
 * In-memory store. findOpenSlots applies the lib-built where/orderBy/take;
 * claimSlot applies the atomic videoId:null + status guard (the same
 * semantics prisma's updateMany gives the worker).
 */
function makeStore(posts: FakePost[]): SlotFillStore & { posts: FakePost[] } {
  return {
    posts,
    async findOpenSlots(args: OpenSlotQueryArgs) {
      const { where } = args;
      return posts
        .filter(
          (p) =>
            p.campaignId === where.campaignId &&
            p.userId === where.userId &&
            p.videoId === where.videoId &&
            (where.status.in as readonly string[]).includes(p.status) &&
            // Time floor is optional now — when omitted, no schedule filter.
            (where.scheduledAt === undefined ||
              p.scheduledAt.getTime() >= where.scheduledAt.gte.getTime()),
        )
        .sort(
          (a, b) =>
            a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .slice(args.skip, args.skip + args.take)
        .map((p) => ({
          id: p.id,
          description: p.description,
          hashtags: p.hashtags,
          scheduledAt: p.scheduledAt,
          creatorRequireApproval: p.creatorRequireApproval ?? null,
          targets: p.targets.map(target => ({ ...target, swelloUseAccountDefaults: null, igFacebookCrosspost: null, tiktokSoundUrl: null })),
        }));
    },
    async claimSlot(args: ClaimSlotArgs) {
      const row = posts.find((p) => p.id === args.where.id);
      if (!row) return { count: 0 };
      if (row.videoId !== args.where.videoId) return { count: 0 };
      if (!(args.where.status.in as readonly string[]).includes(row.status)) {
        return { count: 0 };
      }
      row.videoId = args.data.videoId;
      row.filledFromDriveAt = args.data.filledFromDriveAt;
      return { count: 1 };
    },
  };
}

function claimInput(fileName: string, videoId = "vid-1") {
  return {
    campaignId: "camp-1",
    userId: "user-1",
    videoId,
    fileName,
    now: NOW,
  };
}

function candidate(overrides: Partial<SlotCandidate> = {}): SlotCandidate {
  return {
    id: "slot-1",
    description: "My planned post",
    hashtags: null,
    scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
    creatorRequireApproval: null,
    targets: [],
    ...overrides,
  };
}

// ─── Query arg builder ───────────────────────────────────────────────────────

describe("openSlotQueryArgs", () => {
  it("scopes to the same campaign AND user, videoless, plannable status only", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.where.campaignId).toBe("c");
    expect(args.where.userId).toBe("u");
    expect(args.where.videoId).toBeNull();
    expect(args.where.status.in).toEqual(["SCHEDULED"]);
  });

  it("the plannable set is exactly SCHEDULED (videoless rows are only ever SCHEDULED or CANCELLED)", () => {
    expect([...PLANNABLE_FILL_STATUSES]).toEqual(["SCHEDULED"]);
  });

  it("applies NO time floor by default (caption match is time-agnostic)", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    // A past-scheduled awaiting-video row must still be a fill candidate — the
    // user uploads the matching Drive file whenever; the fill moves it forward.
    expect(args.where.scheduledAt).toBeUndefined();
  });

  it("honors a custom grace window when graceMs is explicitly passed", () => {
    const args = openSlotQueryArgs({
      campaignId: "c",
      userId: "u",
      now: NOW,
      graceMs: HOUR,
    });
    expect(args.where.scheduledAt?.gte.getTime()).toBe(NOW.getTime() - HOUR);
    expect(FILL_GRACE_MS).toBe(6 * HOUR);
  });

  it("orders by earliest scheduledAt, then createdAt (deterministic ties)", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.orderBy).toEqual([{ scheduledAt: "asc" }, { createdAt: "asc" }]);
  });

  it("bounds the candidate fetch (default take)", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.take).toBe(FILL_CANDIDATE_TAKE);
    expect(
      openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW, take: 3 }).take,
    ).toBe(3);
  });

  it("pages via skip (default 0)", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.skip).toBe(0);
    expect(
      openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW, skip: 100 })
        .skip,
    ).toBe(100);
  });

  it("selects the fields the fill needs (caption/hashtags/time/approval/targets)", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.select).toEqual({
      id: true,
      driveWatchFolderId: true,
      description: true,
      hashtags: true,
      scheduledAt: true,
      // The creator's own pre-publish hold. The fill asks the approval gate
      // about the ROW it claims, not just the folder, so it must read this.
      creatorRequireApproval: true,
      targets: { select: { id: true, swelloUseAccountDefaults: true, igFacebookCrosspost: true, tiktokSoundUrl: true } },
    });
  });
});

// ─── Claim arg builder ───────────────────────────────────────────────────────

describe("claimSlotUpdateArgs", () => {
  it("guards the claim on videoId null AND plannable status (atomic)", () => {
    const args = claimSlotUpdateArgs({
      slotId: "p1",
      videoId: "v1",
      claimedAt: NOW,
    });
    expect(args.where).toEqual({
      id: "p1",
      videoId: null,
      status: { in: ["SCHEDULED"] },
    });
  });

  it("writes videoId and the filledFromDriveAt provenance marker together", () => {
    const args = claimSlotUpdateArgs({
      slotId: "p1",
      videoId: "v1",
      claimedAt: NOW,
    });
    expect(args.data).toEqual({ videoId: "v1", filledFromDriveAt: NOW });
  });
});

// ─── Rollback arg builder ────────────────────────────────────────────────────

describe("rollbackSlotClaimArgs (compensate a failed fill)", () => {
  const snapshot = candidate({
    id: "p1",
    description: "Planned Hook",
    hashtags: "#mine",
    scheduledAt: new Date(NOW.getTime() + 3 * HOUR),
  });

  it("guards on the row still holding OUR video in a FILL-OWNED status (never clobbers a concurrent mutation or a user cancel)", () => {
    const args = rollbackSlotClaimArgs({ slot: snapshot, videoId: "vid-9" });
    // The status guard refuses to restore a row the creator CANCELLED
    // mid-fill (Bugbot, PR #338 round 4) — only statuses the fill machinery
    // itself sets are restorable.
    expect(args.where).toEqual({
      id: "p1",
      videoId: "vid-9",
      status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
    });
  });

  it("restores the full pre-claim snapshot and re-opens the row", () => {
    const args = rollbackSlotClaimArgs({ slot: snapshot, videoId: "vid-9" });
    expect(args.data).toEqual({
      driveWatchFolderId: null,
      videoId: null,
      filledFromDriveAt: null,
      description: "Planned Hook",
      hashtags: "#mine",
      status: "SCHEDULED",
      scheduledAt: snapshot.scheduledAt,
      publishJobId: null,
    });
  });

  it("restores null hashtags as null (not the campaign fallback the fill wrote)", () => {
    const args = rollbackSlotClaimArgs({
      slot: candidate({ hashtags: null }),
      videoId: "vid-9",
    });
    expect(args.data.hashtags).toBeNull();
  });
});

// ─── Normalization ───────────────────────────────────────────────────────────

describe("normalizeForSlotMatch", () => {
  it("strips a trailing video extension, case-insensitively", () => {
    expect(normalizeForSlotMatch("My Clip.mp4")).toBe("my clip");
    expect(normalizeForSlotMatch("My Clip.MOV")).toBe("my clip");
    expect(normalizeForSlotMatch("My Clip.WebM")).toBe("my clip");
  });

  it("lowercases (case-insensitive comparison)", () => {
    expect(normalizeForSlotMatch("LAUNCH Day Vibes")).toBe("launch day vibes");
  });

  it("trims and collapses internal whitespace runs", () => {
    expect(normalizeForSlotMatch("  launch   day\tvibes  ")).toBe(
      "launch day vibes",
    );
    expect(normalizeForSlotMatch("line one\nline two")).toBe("line one line two");
  });

  it("strips the extension even with trailing whitespace after it", () => {
    expect(normalizeForSlotMatch("My Clip.mp4  ")).toBe("my clip");
  });

  it("does NOT corrupt dotted text that is not a video extension", () => {
    // A generic "strip after last dot" would turn this into "launching 6".
    expect(normalizeForSlotMatch("Launching 6.10")).toBe("launching 6.10");
    expect(normalizeForSlotMatch("Big news...soon")).toBe("big news...soon");
  });

  it("strips a pasted-filename caption the same way (both sides normalize)", () => {
    expect(normalizeForSlotMatch("demo.mp4")).toBe("demo");
  });

  it("strips exactly ONE trailing extension", () => {
    expect(normalizeForSlotMatch("clip.mp4.mov")).toBe("clip.mp4");
  });

  it("returns empty for empty/whitespace-only input", () => {
    expect(normalizeForSlotMatch("")).toBe("");
    expect(normalizeForSlotMatch("   ")).toBe("");
  });
});

// ─── Matching matrix ─────────────────────────────────────────────────────────

describe("matchSlotsToFileTitle", () => {
  it("exact normalized match wins", () => {
    const slots = [
      candidate({ id: "a", description: "Other caption" }),
      candidate({ id: "b", description: "Launch day vibes" }),
    ];
    const match = matchSlotsToFileTitle(slots, "Launch day vibes.mp4");
    expect(match).toEqual({ kind: "exact", slots: [slots[1]] });
  });

  it("exact match is extension/case/whitespace insensitive on BOTH sides", () => {
    const slots = [
      candidate({ id: "a", description: "  LAUNCH   day vibes " }),
    ];
    const match = matchSlotsToFileTitle(slots, "launch day VIBES.MOV");
    expect(match.kind).toBe("exact");
  });

  it("a caption that pasted the filename still exact-matches its file", () => {
    const slots = [candidate({ id: "a", description: "demo.mp4" })];
    expect(matchSlotsToFileTitle(slots, "demo.mp4").kind).toBe("exact");
  });

  it("exact beats prefix: only the equal slot is returned", () => {
    const slots = [
      candidate({ id: "prefix", description: "Launch day vibes #fyp #ugc" }),
      candidate({ id: "equal", description: "Launch day vibes" }),
    ];
    const match = matchSlotsToFileTitle(slots, "Launch day vibes.mp4");
    expect(match).toEqual({ kind: "exact", slots: [slots[1]] });
  });

  it("EXACTLY ONE prefix match fills (long caption with hashtags)", () => {
    const slots = [
      candidate({ id: "a", description: "Launch day vibes #fyp #ugc #ad" }),
      candidate({ id: "b", description: "Something else entirely" }),
    ];
    const match = matchSlotsToFileTitle(slots, "Launch day vibes.mp4");
    expect(match).toEqual({ kind: "prefix", slot: slots[0] });
  });

  it("multiple prefix candidates are AMBIGUOUS (no fill, never guess)", () => {
    const slots = [
      candidate({ id: "a", description: "Launch day vibes #fyp" }),
      candidate({ id: "b", description: "Launch day vibes part two" }),
    ];
    const match = matchSlotsToFileTitle(slots, "Launch day vibes.mp4");
    expect(match).toEqual({ kind: "ambiguous", prefixCount: 2 });
  });

  it("no match at all → none", () => {
    const slots = [candidate({ id: "a", description: "Totally different" })];
    expect(matchSlotsToFileTitle(slots, "Launch day vibes.mp4")).toEqual({
      kind: "none",
    });
  });

  it("the file title must prefix the caption, not the other way around", () => {
    // Caption is SHORTER than the title: "Launch" does not start with
    // "Launch day vibes", so this is not a match.
    const slots = [candidate({ id: "a", description: "Launch" })];
    expect(matchSlotsToFileTitle(slots, "Launch day vibes.mp4").kind).toBe(
      "none",
    );
  });

  it("an empty-after-normalization file title never matches", () => {
    const slots = [
      candidate({ id: "a", description: "Anything" }),
      candidate({ id: "b", description: "" }),
    ];
    expect(matchSlotsToFileTitle(slots, ".mp4")).toEqual({ kind: "none" });
    expect(matchSlotsToFileTitle(slots, "   ")).toEqual({ kind: "none" });
  });

  it("empty-caption slots never match (no exact, no prefix)", () => {
    const slots = [
      candidate({ id: "a", description: "" }),
      candidate({ id: "b", description: "   " }),
    ];
    expect(matchSlotsToFileTitle(slots, "My video.mp4")).toEqual({
      kind: "none",
    });
  });

  it("multiple EXACT duplicates are all returned in chronological order", () => {
    const slots = [
      candidate({ id: "early", description: "Launch day vibes" }),
      candidate({ id: "late", description: "launch day vibes" }),
    ];
    const match = matchSlotsToFileTitle(slots, "Launch day vibes.mp4");
    expect(match.kind).toBe("exact");
    if (match.kind === "exact") {
      expect(match.slots.map((s) => s.id)).toEqual(["early", "late"]);
    }
  });
});

// ─── Slot selection (matching + atomic claim against the store) ─────────────

describe("claimMatchingOpenSlot — selection", () => {
  it("claims the slot whose caption matches the file title, NOT the earliest", async () => {
    const store = makeStore([
      makePost({
        id: "earlier-other",
        description: "Different caption",
        scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
      }),
      makePost({
        id: "later-match",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 8 * HOUR),
      }),
    ]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4"),
    );
    expect(claimed?.id).toBe("later-match");
    expect(store.posts.find((p) => p.id === "earlier-other")?.videoId).toBeNull();
  });

  it("fills via a single prefix match (caption carries hashtags)", async () => {
    const store = makeStore([
      makePost({ id: "p1", description: "Launch day vibes #fyp #ugc" }),
    ]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4"),
    );
    expect(claimed?.id).toBe("p1");
  });

  it("ambiguous prefix candidates → null and NO slot is touched", async () => {
    const store = makeStore([
      makePost({ id: "a", description: "Launch day vibes #fyp" }),
      makePost({ id: "b", description: "Launch day vibes part two" }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
    expect(store.posts.every((p) => p.videoId === null)).toBe(true);
  });

  it("no matching caption → null (caller creates a new row)", async () => {
    const store = makeStore([
      makePost({ id: "a", description: "Unrelated caption" }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
  });

  it("an empty-caption slot is never filled (matching needs a caption)", async () => {
    const store = makeStore([makePost({ id: "empty", description: "" })]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("My video.mp4")),
    ).toBeNull();
    expect(store.posts[0].videoId).toBeNull();
  });

  it("ignores a matching caption in a DIFFERENT campaign (same user)", async () => {
    const store = makeStore([
      makePost({
        id: "other-campaign",
        campaignId: "camp-2",
        description: "Launch day vibes",
      }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
  });

  it("ignores matching rows with NO campaign (unbound drafts)", async () => {
    const store = makeStore([
      makePost({
        id: "unbound",
        campaignId: null,
        description: "Launch day vibes",
      }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
  });

  it("ignores another USER's matching row in the same campaign", async () => {
    const store = makeStore([
      makePost({
        id: "other-user",
        userId: "user-2",
        description: "Launch day vibes",
      }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
  });

  it("never touches a matching row that already has a video", async () => {
    const store = makeStore([
      makePost({
        id: "has-video",
        videoId: "vid-existing",
        description: "Launch day vibes",
      }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
    // The existing video is never overwritten.
    expect(store.posts[0].videoId).toBe("vid-existing");
  });

  it.each([
    "CANCELLED",
    "REJECTED",
    "PUBLISHED",
    "PUBLISHING",
    "PARTIALLY_PUBLISHED",
    "FAILED",
    "PENDING_APPROVAL",
  ])("never touches a matching %s row", async (status) => {
    const store = makeStore([
      makePost({ id: "decided", status, description: "Launch day vibes" }),
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
    expect(store.posts[0].videoId).toBeNull();
  });

  it("fills a matching slot scheduled in the past (time-agnostic by default)", async () => {
    const store = makeStore([
      makePost({
        id: "just-passed",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() - FILL_GRACE_MS),
      }),
    ]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4"),
    );
    expect(claimed?.id).toBe("just-passed");
  });

  it("fills a matching slot scheduled LONG in the past — caption match wins, schedule is irrelevant", async () => {
    // The reported bug: an awaiting-video row whose planned time passed days
    // ago still shows "Awaiting video", so a matching Drive upload MUST fill it
    // (the old 6h grace floor wrongly excluded it). The fill reschedules forward.
    const store = makeStore([
      makePost({
        id: "old-but-matching",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() - 30 * 24 * HOUR),
      }),
    ]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4"),
    );
    expect(claimed?.id).toBe("old-but-matching");
  });

  it("returns null when there are no open slots at all", async () => {
    const store = makeStore([]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Anything.mp4")),
    ).toBeNull();
  });

  it("stamps videoId + filledFromDriveAt on the claimed row", async () => {
    const store = makeStore([
      makePost({ id: "p1", description: "Launch day vibes" }),
    ]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4", "vid-9"),
    );
    expect(claimed?.id).toBe("p1");
    expect(store.posts[0].videoId).toBe("vid-9");
    expect(store.posts[0].filledFromDriveAt).toEqual(NOW);
  });
});

// ─── Batch behavior + concurrency + idempotency ──────────────────────────────

describe("claimMatchingOpenSlot — batch behavior", () => {
  it("each file fills ITS matching slot, regardless of upload order", async () => {
    const store = makeStore([
      makePost({
        id: "slot-a",
        description: "Video A",
        scheduledAt: new Date(NOW.getTime() + 4 * HOUR),
      }),
      makePost({
        id: "slot-b",
        description: "Video B",
        scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
      }),
    ]);
    const first = await claimMatchingOpenSlot(
      store,
      claimInput("Video A.mp4", "vid-A"),
    );
    const second = await claimMatchingOpenSlot(
      store,
      claimInput("Video B.mp4", "vid-B"),
    );
    const third = await claimMatchingOpenSlot(
      store,
      claimInput("Video C.mp4", "vid-C"),
    );
    expect(first?.id).toBe("slot-a");
    expect(second?.id).toBe("slot-b");
    // Third file matches nothing → new-row path.
    expect(third).toBeNull();
    expect(store.posts.find((p) => p.id === "slot-a")?.videoId).toBe("vid-A");
    expect(store.posts.find((p) => p.id === "slot-b")?.videoId).toBe("vid-B");
  });

  it("duplicate exact captions: successive same-named files fill them chronologically", async () => {
    const store = makeStore([
      makePost({
        id: "dup-late",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 4 * HOUR),
      }),
      makePost({
        id: "dup-early",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 1 * HOUR),
      }),
    ]);
    const first = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4", "vid-A"),
    );
    const second = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4", "vid-B"),
    );
    expect(first?.id).toBe("dup-early");
    expect(second?.id).toBe("dup-late");
  });
});

// ─── Pagination (the scan covers ALL open slots, not just the first page) ────

describe("claimMatchingOpenSlot — pagination across the full candidate set", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** n filler rows with unrelated captions, earliest-first. */
  function fillers(n: number): ReturnType<typeof makePost>[] {
    return Array.from({ length: n }, (_, i) =>
      makePost({
        id: `filler-${i}`,
        description: `Unrelated filler caption ${i}`,
        scheduledAt: new Date(NOW.getTime() + (i + 1) * 60_000),
      }),
    );
  }

  it(`finds and claims an exact match BEYOND the first page (position > ${FILL_CANDIDATE_TAKE})`, async () => {
    const beyond = makePost({
      id: "beyond-page-one",
      description: "Launch day vibes",
      // Later than every filler → sorts past the first 50-row page.
      scheduledAt: new Date(NOW.getTime() + 10 * 24 * HOUR),
    });
    const store = makeStore([...fillers(FILL_CANDIDATE_TAKE + 4), beyond]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4"),
    );
    expect(claimed?.id).toBe("beyond-page-one");
    expect(
      store.posts.find((p) => p.id === "beyond-page-one")?.videoId,
    ).toBe("vid-1");
  });

  it("finds a single PREFIX match beyond the first page", async () => {
    const beyond = makePost({
      id: "prefix-beyond",
      description: "Launch day vibes #fyp #ugc",
      scheduledAt: new Date(NOW.getTime() + 10 * 24 * HOUR),
    });
    const store = makeStore([...fillers(FILL_CANDIDATE_TAKE + 4), beyond]);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput("Launch day vibes.mp4"),
    );
    expect(claimed?.id).toBe("prefix-beyond");
  });

  it("prefix candidates split ACROSS page boundaries are ambiguous together (no fill)", async () => {
    // One prefix candidate inside page one, the other past it. Per-page
    // matching would see each page's candidate as "exactly one" and guess;
    // the global pass must call it ambiguous and fill nothing.
    const inPageOne = makePost({
      id: "prefix-in-page-one",
      description: "Launch day vibes #fyp",
      scheduledAt: new Date(NOW.getTime() + 30_000),
    });
    const beyond = makePost({
      id: "prefix-beyond",
      description: "Launch day vibes part two",
      scheduledAt: new Date(NOW.getTime() + 10 * 24 * HOUR),
    });
    const store = makeStore([
      inPageOne,
      ...fillers(FILL_CANDIDATE_TAKE + 4),
      beyond,
    ]);
    expect(
      await claimMatchingOpenSlot(store, claimInput("Launch day vibes.mp4")),
    ).toBeNull();
    expect(store.posts.every((p) => p.videoId === null)).toBe(true);
  });

  it("a race loser walks exact duplicates ACROSS pages", async () => {
    const posts = [
      makePost({
        id: "dup-page-one",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 30_000),
      }),
      ...fillers(FILL_CANDIDATE_TAKE + 4),
      makePost({
        id: "dup-beyond",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 10 * 24 * HOUR),
      }),
    ];
    const live = makeStore(posts);
    // Tick B pages off a STALE snapshot taken before tick A claimed — the
    // worst-case interleave (same pattern as the single-page race tests).
    const snapshot = makeStore(posts.map((p) => ({ ...p })));
    await live.claimSlot(
      claimSlotUpdateArgs({
        slotId: "dup-page-one",
        videoId: "vid-A",
        claimedAt: NOW,
      }),
    );
    const tickB: SlotFillStore = {
      findOpenSlots: (args) => snapshot.findOpenSlots(args),
      claimSlot: live.claimSlot,
    };
    // Both duplicates are collected (pages 1 and 2); the page-one claim
    // loses (count 0) and the exact tier falls to the beyond-page duplicate.
    const claimed = await claimMatchingOpenSlot(
      tickB,
      claimInput("Launch day vibes.mp4", "vid-B"),
    );
    expect(claimed?.id).toBe("dup-beyond");
    expect(posts.find((p) => p.id === "dup-page-one")?.videoId).toBe("vid-A");
    expect(posts.find((p) => p.id === "dup-beyond")?.videoId).toBe("vid-B");
  });

  it("honors the hard candidate bound: slots beyond it are not considered (logged)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const beyondCap = makePost({
      id: "beyond-cap",
      description: "Launch day vibes",
      scheduledAt: new Date(NOW.getTime() + 10 * 24 * HOUR),
    });
    const store = makeStore([...fillers(6), beyondCap]);
    const claimed = await claimMatchingOpenSlot(store, {
      ...claimInput("Launch day vibes.mp4"),
      batchSize: 2,
      maxCandidates: 4,
    });
    // Truncated before reaching the match → falls through to the new-row
    // path (pre-pagination behavior), and the truncation is logged.
    expect(claimed).toBeNull();
    expect(beyondCap.videoId).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("candidate bound"),
    );
  });

  it("still fills an in-bound match when the scan truncates", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const inBound = makePost({
      id: "in-bound",
      description: "Launch day vibes",
      scheduledAt: new Date(NOW.getTime() + 1_000),
    });
    const store = makeStore([inBound, ...fillers(8)]);
    const claimed = await claimMatchingOpenSlot(store, {
      ...claimInput("Launch day vibes.mp4"),
      batchSize: 2,
      maxCandidates: 4,
    });
    expect(claimed?.id).toBe("in-bound");
    expect(warn).toHaveBeenCalled();
  });

  it("no log and full scan when the candidates fit inside the bound", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const store = makeStore(fillers(5));
    expect(
      await claimMatchingOpenSlot(store, {
        ...claimInput("Launch day vibes.mp4"),
        batchSize: 2,
      }),
    ).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("the default bound is 1000 candidates in pages of 50", () => {
    expect(FILL_CANDIDATE_MAX).toBe(1000);
    expect(FILL_CANDIDATE_TAKE).toBe(50);
  });
});

describe("claimMatchingOpenSlot — concurrency (atomic claim)", () => {
  it("two concurrent ingests + one matching slot: exactly one fill, the other gets null (new row)", async () => {
    const posts = [makePost({ id: "only-slot", description: "Launch day vibes" })];
    const live = makeStore(posts);
    // Interleave: BOTH ticks read the candidate list BEFORE either claims —
    // the worst-case race. The claim guard must let exactly one through.
    const staleRead = await live.findOpenSlots(
      openSlotQueryArgs({ campaignId: "camp-1", userId: "user-1", now: NOW }),
    );
    expect(staleRead).toHaveLength(1);

    const tickA: SlotFillStore = {
      findOpenSlots: async () => staleRead,
      claimSlot: live.claimSlot,
    };
    const tickB: SlotFillStore = {
      findOpenSlots: async () => staleRead,
      claimSlot: live.claimSlot,
    };

    const resultA = await claimMatchingOpenSlot(
      tickA,
      claimInput("Launch day vibes.mp4", "vid-A"),
    );
    const resultB = await claimMatchingOpenSlot(
      tickB,
      claimInput("Launch day vibes.mp4", "vid-B"),
    );

    expect(resultA?.id).toBe("only-slot");
    expect(resultB).toBeNull(); // loser falls through to the new-row path
    expect(posts[0].videoId).toBe("vid-A"); // never overwritten by vid-B
  });

  it("a race loser falls to the NEXT exact duplicate (interchangeable captions)", async () => {
    const posts = [
      makePost({
        id: "dup-1",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + HOUR),
      }),
      makePost({
        id: "dup-2",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 2 * HOUR),
      }),
    ];
    const live = makeStore(posts);
    const staleRead = await live.findOpenSlots(
      openSlotQueryArgs({ campaignId: "camp-1", userId: "user-1", now: NOW }),
    );

    // Tick A claims dup-1 directly (winner).
    await live.claimSlot(
      claimSlotUpdateArgs({ slotId: "dup-1", videoId: "vid-A", claimedAt: NOW }),
    );

    // Tick B works off the stale list: dup-1 claim fails (count 0); the
    // exact tier moves on to the identical-caption dup-2.
    const tickB: SlotFillStore = {
      findOpenSlots: async () => staleRead,
      claimSlot: live.claimSlot,
    };
    const resultB = await claimMatchingOpenSlot(
      tickB,
      claimInput("Launch day vibes.mp4", "vid-B"),
    );
    expect(resultB?.id).toBe("dup-2");
    expect(posts[0].videoId).toBe("vid-A");
    expect(posts[1].videoId).toBe("vid-B");
  });

  it("a PREFIX race loser never guesses another slot (null, even with other open slots)", async () => {
    const posts = [
      makePost({ id: "prefix-slot", description: "Launch day vibes #fyp" }),
      makePost({
        id: "unrelated-open",
        description: "Different caption",
        scheduledAt: new Date(NOW.getTime() + 5 * HOUR),
      }),
    ];
    const live = makeStore(posts);
    const staleRead = await live.findOpenSlots(
      openSlotQueryArgs({ campaignId: "camp-1", userId: "user-1", now: NOW }),
    );

    // Another tick wins the single prefix candidate.
    await live.claimSlot(
      claimSlotUpdateArgs({
        slotId: "prefix-slot",
        videoId: "vid-A",
        claimedAt: NOW,
      }),
    );

    const tickB: SlotFillStore = {
      findOpenSlots: async () => staleRead,
      claimSlot: live.claimSlot,
    };
    const resultB = await claimMatchingOpenSlot(
      tickB,
      claimInput("Launch day vibes.mp4", "vid-B"),
    );
    expect(resultB).toBeNull();
    expect(posts[1].videoId).toBeNull(); // the unrelated slot was not guessed
  });
});

describe("ingest idempotency (per-file dedupe extends to the fill path)", () => {
  /**
   * Mirror of the worker's per-file flow: the Video row (carrying the
   * driveFileId dedup marker) is created BEFORE the fill/new-row branch, so
   * a re-processed Drive file is skipped before it can fill a second slot
   * or create a second row.
   */
  async function simulateIngest(
    store: SlotFillStore,
    videos: Array<{ id: string; driveFileId: string }>,
    newRows: string[],
    driveFileId: string,
    fileName: string,
  ): Promise<"deduped" | "filled" | "new-row"> {
    if (videos.some((v) => v.driveFileId === driveFileId)) return "deduped";
    const video = { id: `vid-${videos.length + 1}`, driveFileId };
    videos.push(video);
    const claimed = await claimMatchingOpenSlot(
      store,
      claimInput(fileName, video.id),
    );
    if (claimed) return "filled";
    newRows.push(video.id);
    return "new-row";
  }

  it("the same Drive file re-processed does NOT fill a second slot or create a row", async () => {
    const store = makeStore([
      makePost({ id: "slot-1", description: "Launch day vibes" }),
      makePost({
        id: "slot-2",
        description: "Launch day vibes",
        scheduledAt: new Date(NOW.getTime() + 5 * HOUR),
      }),
    ]);
    const videos: Array<{ id: string; driveFileId: string }> = [];
    const newRows: string[] = [];

    expect(
      await simulateIngest(store, videos, newRows, "drive-X", "Launch day vibes.mp4"),
    ).toBe("filled");
    // Poll 2 sees the same file: dedup marker short-circuits everything.
    expect(
      await simulateIngest(store, videos, newRows, "drive-X", "Launch day vibes.mp4"),
    ).toBe("deduped");

    expect(store.posts.filter((p) => p.videoId !== null)).toHaveLength(1);
    expect(newRows).toHaveLength(0);
    expect(videos).toHaveLength(1);
  });

  it("no matching slot → new row (existing behavior pinned)", async () => {
    const store = makeStore([
      makePost({ id: "open-but-different", description: "Other caption" }),
    ]);
    const videos: Array<{ id: string; driveFileId: string }> = [];
    const newRows: string[] = [];
    expect(
      await simulateIngest(store, videos, newRows, "drive-Y", "Launch day vibes.mp4"),
    ).toBe("new-row");
    expect(newRows).toHaveLength(1);
  });
});

// ─── Caption / hashtags / schedule decisions ─────────────────────────────────

describe("resolveFillCaption (row caption wins; filename only fills empties)", () => {
  it("keeps the row's caption when present", () => {
    expect(resolveFillCaption("My planned hook", "drive-file")).toBe(
      "My planned hook",
    );
  });

  it("keeps a multi-line row caption verbatim", () => {
    expect(resolveFillCaption("line one\nline two", "f")).toBe("line one\nline two");
  });

  it("falls back to the filename for an empty caption (defensive)", () => {
    expect(resolveFillCaption("", "drive-file")).toBe("drive-file");
  });

  it("treats whitespace-only as no caption", () => {
    expect(resolveFillCaption("   \n  ", "drive-file")).toBe("drive-file");
  });

  it("handles null/undefined like empty", () => {
    expect(resolveFillCaption(null, "drive-file")).toBe("drive-file");
    expect(resolveFillCaption(undefined, "drive-file")).toBe("drive-file");
  });
});

describe("resolveFillHashtags (row hashtags win; campaign defaults fall back)", () => {
  it("keeps the row's hashtags when present", () => {
    expect(resolveFillHashtags("#mine", "#campaign")).toBe("#mine");
  });

  it("falls back to campaign defaults when the row has none", () => {
    expect(resolveFillHashtags(null, "#campaign")).toBe("#campaign");
    expect(resolveFillHashtags("", "#campaign")).toBe("#campaign");
    expect(resolveFillHashtags("   ", "#campaign")).toBe("#campaign");
  });

  it("returns null when neither exists", () => {
    expect(resolveFillHashtags(null, null)).toBeNull();
    expect(resolveFillHashtags("", "")).toBeNull();
    expect(resolveFillHashtags(undefined, undefined)).toBeNull();
  });
});

describe("resolveFillSchedule (keep future times; move just-passed ones)", () => {
  it("keeps a future scheduledFor", () => {
    expect(resolveFillSchedule(new Date(NOW.getTime() + 1), NOW)).toBe("keep");
    expect(resolveFillSchedule(new Date(NOW.getTime() + 3 * HOUR), NOW)).toBe(
      "keep",
    );
  });

  it("moves a passed scheduledFor (grace-window rows)", () => {
    expect(resolveFillSchedule(new Date(NOW.getTime() - 1), NOW)).toBe("move");
    expect(resolveFillSchedule(new Date(NOW.getTime() - 5 * HOUR), NOW)).toBe(
      "move",
    );
  });

  it("treats exactly-now as passed (publish buffer needs future time)", () => {
    expect(resolveFillSchedule(new Date(NOW.getTime()), NOW)).toBe("move");
  });

  it("boosted: a time under the 3h floor moves; at/over the floor keeps", () => {
    const b = { boosted: true };
    expect(resolveFillSchedule(new Date(NOW.getTime() + HOUR), NOW, b)).toBe("move");
    expect(resolveFillSchedule(new Date(NOW.getTime() + 3 * HOUR - 1), NOW, b)).toBe("move");
    expect(resolveFillSchedule(new Date(NOW.getTime() + 3 * HOUR), NOW, b)).toBe("keep");
    // non-boosted is unchanged
    expect(resolveFillSchedule(new Date(NOW.getTime() + HOUR), NOW)).toBe("keep");
  });

  it("boosted and held: the 4h10 held floor (approval closes 3h before it goes out, plus margin)", () => {
    const h = { boosted: true, held: true };
    expect(resolveFillSchedule(new Date(NOW.getTime() + 3 * HOUR + 30 * 60_000), NOW, h)).toBe("move");
    expect(resolveFillSchedule(new Date(NOW.getTime() + 4 * HOUR), NOW, h)).toBe("move");
    expect(resolveFillSchedule(new Date(NOW.getTime() + HELD_BOOSTED_MIN_LEAD_MS - 1), NOW, h)).toBe("move");
    expect(resolveFillSchedule(new Date(NOW.getTime() + HELD_BOOSTED_MIN_LEAD_MS), NOW, h)).toBe("keep");
    // held alone (normal rail) keeps any future time
    expect(resolveFillSchedule(new Date(NOW.getTime() + HOUR), NOW, { held: true })).toBe("keep");
  });
});

// ─── Truncated scan disables the prefix tier (Bugbot, PR #338 round 5) ──────

describe("claimMatchingOpenSlot · truncated scan never trusts prefix uniqueness", () => {
  const at = (h: number) => new Date(NOW.getTime() + h * HOUR);

  it("a prefix match on a truncated candidate set is ignored (falls through to a new row)", async () => {
    // Cap 3 with 4 open rows: the scan truncates with row 4 unseen. The
    // in-bound prefix candidate (s3) might have a twin beyond the bound
    // (s4 IS one) — never guess on a partial view.
    const store = makeStore([
      makePost({ id: "s1", description: "Alpha", scheduledAt: at(1) }),
      makePost({ id: "s2", description: "Beta", scheduledAt: at(2) }),
      makePost({
        id: "s3",
        description: "Launch day vibes #fyp",
        scheduledAt: at(3),
      }),
      makePost({
        id: "s4",
        description: "Launch day vibes part two",
        scheduledAt: at(4),
      }),
    ]);
    const claimed = await claimMatchingOpenSlot(store, {
      ...claimInput("Launch day vibes.mp4"),
      batchSize: 3,
      maxCandidates: 3,
    });
    expect(claimed).toBeNull();
    expect(store.posts.every((p) => p.videoId === null)).toBe(true);
  });

  it("an EXACT match still fills on a truncated scan (duplicates are interchangeable)", async () => {
    const store = makeStore([
      makePost({ id: "s1", description: "Alpha", scheduledAt: at(1) }),
      makePost({ id: "s2", description: "Beta", scheduledAt: at(2) }),
      makePost({
        id: "s3",
        description: "Launch day vibes",
        scheduledAt: at(3),
      }),
      makePost({ id: "s4", description: "Gamma", scheduledAt: at(4) }),
    ]);
    const claimed = await claimMatchingOpenSlot(store, {
      ...claimInput("Launch day vibes.mp4"),
      batchSize: 3,
      maxCandidates: 3,
    });
    expect(claimed?.id).toBe("s3");
  });

  it("an untruncated scan keeps normal prefix behavior", async () => {
    const store = makeStore([
      makePost({ id: "s1", description: "Alpha", scheduledAt: at(1) }),
      makePost({
        id: "s2",
        description: "Launch day vibes #fyp",
        scheduledAt: at(2),
      }),
    ]);
    const claimed = await claimMatchingOpenSlot(store, {
      ...claimInput("Launch day vibes.mp4"),
      batchSize: 3,
      maxCandidates: 1000,
    });
    expect(claimed?.id).toBe("s2");
  });
});

it.each([null, "original-folder"])("failed fill restores exact prior folder provenance %s", prior => {
  const slot = { id: "slot", driveWatchFolderId: prior, description: "hook", hashtags: null, scheduledAt: NOW, creatorRequireApproval: null, targets: [] };
  const rollback = rollbackSlotClaimArgs({ slot, videoId: "failed-video" });
  expect(rollback.data.driveWatchFolderId).toBe(prior);
});
