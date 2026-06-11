/**
 * "Drive fills your plan" — slot-fill selection, claiming, and decision
 * helpers (lib/drive/slot-fill.ts).
 *
 * The in-memory store interprets EXACTLY the arg shapes the lib builds
 * (openSlotQueryArgs / claimSlotUpdateArgs), so the where-clause scoping
 * (campaign+user, videoId null, plannable status, grace window), the
 * chronological ordering, AND the atomic videoId:null claim guard are all
 * exercised by the same code paths the worker runs against prisma.
 */
import { describe, it, expect } from "vitest";
import {
  FILL_GRACE_MS,
  FILL_CANDIDATE_TAKE,
  PLANNABLE_FILL_STATUSES,
  openSlotQueryArgs,
  claimSlotUpdateArgs,
  claimEarliestOpenSlot,
  resolveFillCaption,
  resolveFillHashtags,
  resolveFillSchedule,
  type OpenSlotQueryArgs,
  type ClaimSlotArgs,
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
  targets: Array<{ id: string }>;
}

function makePost(overrides: Partial<FakePost> = {}): FakePost {
  return {
    id: "post-1",
    campaignId: "camp-1",
    userId: "user-1",
    videoId: null,
    status: "SCHEDULED",
    description: "",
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
            p.scheduledAt.getTime() >= where.scheduledAt.gte.getTime(),
        )
        .sort(
          (a, b) =>
            a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
            a.createdAt.getTime() - b.createdAt.getTime(),
        )
        .slice(0, args.take)
        .map((p) => ({
          id: p.id,
          description: p.description,
          hashtags: p.hashtags,
          scheduledAt: p.scheduledAt,
          targets: p.targets,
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

function claimInput(videoId = "vid-1") {
  return { campaignId: "camp-1", userId: "user-1", videoId, now: NOW };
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

  it("applies the 6h grace floor by default", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.where.scheduledAt.gte.getTime()).toBe(NOW.getTime() - 6 * HOUR);
    expect(FILL_GRACE_MS).toBe(6 * HOUR);
  });

  it("honors a custom grace window", () => {
    const args = openSlotQueryArgs({
      campaignId: "c",
      userId: "u",
      now: NOW,
      graceMs: HOUR,
    });
    expect(args.where.scheduledAt.gte.getTime()).toBe(NOW.getTime() - HOUR);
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

  it("selects the fields the fill needs (caption/hashtags/time/targets)", () => {
    const args = openSlotQueryArgs({ campaignId: "c", userId: "u", now: NOW });
    expect(args.select).toEqual({
      id: true,
      description: true,
      hashtags: true,
      scheduledAt: true,
      targets: { select: { id: true } },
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

// ─── Slot selection ─────────────────────────────────────────────────────────

describe("claimEarliestOpenSlot — selection", () => {
  it("claims the EARLIEST open slot of several", async () => {
    const store = makeStore([
      makePost({ id: "late", scheduledAt: new Date(NOW.getTime() + 8 * HOUR) }),
      makePost({ id: "early", scheduledAt: new Date(NOW.getTime() + 1 * HOUR) }),
      makePost({ id: "mid", scheduledAt: new Date(NOW.getTime() + 4 * HOUR) }),
    ]);
    const claimed = await claimEarliestOpenSlot(store, claimInput());
    expect(claimed?.id).toBe("early");
  });

  it("breaks scheduledAt ties by createdAt (oldest row wins)", async () => {
    const at = new Date(NOW.getTime() + 2 * HOUR);
    const store = makeStore([
      makePost({ id: "newer", scheduledAt: at, createdAt: new Date(NOW.getTime() - HOUR) }),
      makePost({ id: "older", scheduledAt: at, createdAt: new Date(NOW.getTime() - 48 * HOUR) }),
    ]);
    const claimed = await claimEarliestOpenSlot(store, claimInput());
    expect(claimed?.id).toBe("older");
  });

  it("ignores rows in a DIFFERENT campaign (same user)", async () => {
    const store = makeStore([
      makePost({ id: "other-campaign", campaignId: "camp-2" }),
    ]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
  });

  it("ignores rows with NO campaign (unbound drafts)", async () => {
    const store = makeStore([makePost({ id: "unbound", campaignId: null })]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
  });

  it("ignores another USER's rows in the same campaign", async () => {
    const store = makeStore([makePost({ id: "other-user", userId: "user-2" })]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
  });

  it("never touches a row that already has a video", async () => {
    const store = makeStore([
      makePost({ id: "has-video", videoId: "vid-existing" }),
    ]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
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
  ])("never touches a %s row", async (status) => {
    const store = makeStore([makePost({ id: "decided", status })]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
    expect(store.posts[0].videoId).toBeNull();
  });

  it("includes a just-passed slot EXACTLY at the 6h grace boundary", async () => {
    const store = makeStore([
      makePost({
        id: "boundary",
        scheduledAt: new Date(NOW.getTime() - FILL_GRACE_MS),
      }),
    ]);
    const claimed = await claimEarliestOpenSlot(store, claimInput());
    expect(claimed?.id).toBe("boundary");
  });

  it("excludes a slot 1ms older than the grace boundary", async () => {
    const store = makeStore([
      makePost({
        id: "too-old",
        scheduledAt: new Date(NOW.getTime() - FILL_GRACE_MS - 1),
      }),
    ]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
  });

  it("prefers a within-grace past slot over a later future slot (chronological)", async () => {
    const store = makeStore([
      makePost({ id: "future", scheduledAt: new Date(NOW.getTime() + HOUR) }),
      makePost({ id: "graced", scheduledAt: new Date(NOW.getTime() - HOUR) }),
    ]);
    const claimed = await claimEarliestOpenSlot(store, claimInput());
    expect(claimed?.id).toBe("graced");
  });

  it("returns null when no open slot exists (caller creates a new row)", async () => {
    const store = makeStore([]);
    expect(await claimEarliestOpenSlot(store, claimInput())).toBeNull();
  });

  it("stamps videoId + filledFromDriveAt on the claimed row", async () => {
    const store = makeStore([makePost({ id: "p1" })]);
    const claimed = await claimEarliestOpenSlot(store, claimInput("vid-9"));
    expect(claimed?.id).toBe("p1");
    expect(store.posts[0].videoId).toBe("vid-9");
    expect(store.posts[0].filledFromDriveAt).toEqual(NOW);
  });
});

// ─── Ordering across a batch + concurrency + idempotency ───────────────────

describe("claimEarliestOpenSlot — batch ordering", () => {
  it("successive files fill successive open slots in chronological order", async () => {
    const store = makeStore([
      makePost({ id: "slot-2", scheduledAt: new Date(NOW.getTime() + 4 * HOUR) }),
      makePost({ id: "slot-1", scheduledAt: new Date(NOW.getTime() + 1 * HOUR) }),
    ]);
    const first = await claimEarliestOpenSlot(store, claimInput("vid-A"));
    const second = await claimEarliestOpenSlot(store, claimInput("vid-B"));
    const third = await claimEarliestOpenSlot(store, claimInput("vid-C"));
    expect(first?.id).toBe("slot-1");
    expect(second?.id).toBe("slot-2");
    // Third file finds no open slot → new-row path.
    expect(third).toBeNull();
    expect(store.posts.find((p) => p.id === "slot-1")?.videoId).toBe("vid-A");
    expect(store.posts.find((p) => p.id === "slot-2")?.videoId).toBe("vid-B");
  });
});

describe("claimEarliestOpenSlot — concurrency (atomic claim)", () => {
  it("two concurrent ingests + one slot: exactly one fill, the other gets null (new row)", async () => {
    const posts = [makePost({ id: "only-slot" })];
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

    const resultA = await claimEarliestOpenSlot(tickA, claimInput("vid-A"));
    const resultB = await claimEarliestOpenSlot(tickB, claimInput("vid-B"));

    expect(resultA?.id).toBe("only-slot");
    expect(resultB).toBeNull(); // loser falls through to the new-row path
    expect(posts[0].videoId).toBe("vid-A"); // never overwritten by vid-B
  });

  it("a loser with MORE candidates falls to the next-earliest open slot", async () => {
    const posts = [
      makePost({ id: "slot-1", scheduledAt: new Date(NOW.getTime() + HOUR) }),
      makePost({ id: "slot-2", scheduledAt: new Date(NOW.getTime() + 2 * HOUR) }),
    ];
    const live = makeStore(posts);
    const staleRead = await live.findOpenSlots(
      openSlotQueryArgs({ campaignId: "camp-1", userId: "user-1", now: NOW }),
    );

    // Tick A claims slot-1 directly (winner).
    await live.claimSlot(
      claimSlotUpdateArgs({ slotId: "slot-1", videoId: "vid-A", claimedAt: NOW }),
    );

    // Tick B works off the stale list: slot-1 claim fails (count 0), the
    // loop moves on and claims slot-2.
    const tickB: SlotFillStore = {
      findOpenSlots: async () => staleRead,
      claimSlot: live.claimSlot,
    };
    const resultB = await claimEarliestOpenSlot(tickB, claimInput("vid-B"));
    expect(resultB?.id).toBe("slot-2");
    expect(posts[0].videoId).toBe("vid-A");
    expect(posts[1].videoId).toBe("vid-B");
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
  ): Promise<"deduped" | "filled" | "new-row"> {
    if (videos.some((v) => v.driveFileId === driveFileId)) return "deduped";
    const video = { id: `vid-${videos.length + 1}`, driveFileId };
    videos.push(video);
    const claimed = await claimEarliestOpenSlot(store, claimInput(video.id));
    if (claimed) return "filled";
    newRows.push(video.id);
    return "new-row";
  }

  it("the same Drive file re-processed does NOT fill a second slot or create a row", async () => {
    const store = makeStore([
      makePost({ id: "slot-1" }),
      makePost({ id: "slot-2", scheduledAt: new Date(NOW.getTime() + 5 * HOUR) }),
    ]);
    const videos: Array<{ id: string; driveFileId: string }> = [];
    const newRows: string[] = [];

    expect(await simulateIngest(store, videos, newRows, "drive-X")).toBe("filled");
    // Poll 2 sees the same file: dedup marker short-circuits everything.
    expect(await simulateIngest(store, videos, newRows, "drive-X")).toBe("deduped");

    expect(store.posts.filter((p) => p.videoId !== null)).toHaveLength(1);
    expect(newRows).toHaveLength(0);
    expect(videos).toHaveLength(1);
  });

  it("no open slot → new row (existing behavior pinned)", async () => {
    const store = makeStore([]);
    const videos: Array<{ id: string; driveFileId: string }> = [];
    const newRows: string[] = [];
    expect(await simulateIngest(store, videos, newRows, "drive-Y")).toBe("new-row");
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

  it("falls back to the filename for an empty caption (draft default)", () => {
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
});
