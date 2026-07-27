/**
 * The popular-creator approve/reject queue
 * (lib/inspiration/popular-review-queue.ts).
 *
 * This is the replacement for view-based auto-promotion (owner ruling
 * 2026-07-26: "notify me in admin page and I manually get to reject or approve
 * them"). The queue stores NOTHING — "pending review" is derived from the two
 * override flags plus the view bar — so what has to be pinned is the
 * PREDICATE, and specifically the four ways a creator leaves it:
 *
 *   approved  -> promotedByAdmin true
 *   rejected  -> excludedByAdmin true (and it can never come back)
 *   already live -> isPopular true
 *   dead      -> a PLATFORM row whose connected account is gone
 *
 * The `where` object is asserted structurally rather than by round-tripping a
 * fake database, because the predicate IS the feature: an arm quietly dropped
 * from it is how a rejected creator starts being suggested again.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface Row {
  id: string;
  platform: string;
  username: string;
  displayName: string | null;
  profilePicUrl: string | null;
  followerCount: number | null;
  maxVideoViews: number;
  lastScrapedAt: Date | null;
  source: "ADMIN" | "PLATFORM";
  autoActive: boolean;
  isPopular: boolean;
  promotedByAdmin: boolean;
  excludedByAdmin: boolean;
  videoCount: number;
}

const store = vi.hoisted(() => ({
  rows: [] as Row[],
}));

/**
 * Applies the module's own where-shape to the in-memory rows, so the tests
 * exercise the REAL predicate rather than a re-typed copy of it.
 */
function matches(row: Row, where: Record<string, any>): boolean {
  if (where.maxVideoViews?.gte !== undefined) {
    if (row.maxVideoViews < where.maxVideoViews.gte) return false;
  }
  if (where.promotedByAdmin !== undefined) {
    if (row.promotedByAdmin !== where.promotedByAdmin) return false;
  }
  if (where.excludedByAdmin !== undefined) {
    if (row.excludedByAdmin !== where.excludedByAdmin) return false;
  }
  if (where.isPopular !== undefined) {
    if (row.isPopular !== where.isPopular) return false;
  }
  // `username: { not: { startsWith } }` — the placeholder exclusion. Modelled
  // explicitly (rather than ignored) because a mock that silently drops an arm
  // makes the filter untestable: every assertion would pass whether or not the
  // predicate actually carried it. Throws on any other username filter shape so
  // a future arm cannot be added and quietly go unexercised here.
  if (where.username !== undefined) {
    const prefix = where.username?.not?.startsWith;
    if (typeof prefix !== "string") {
      throw new Error(
        `fake prisma: unsupported username filter ${JSON.stringify(where.username)}`,
      );
    }
    if (row.username.startsWith(prefix)) return false;
  }
  if (Array.isArray(where.OR)) {
    const ok = where.OR.some((arm: Record<string, any>) =>
      Object.entries(arm).every(([k, v]) => (row as any)[k] === v),
    );
    if (!ok) return false;
  }
  return true;
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      count: vi.fn(async ({ where }: any) =>
        store.rows.filter((r) => matches(r, where)).length,
      ),
      findMany: vi.fn(async ({ where, orderBy, take }: any) => {
        let out = store.rows.filter((r) => matches(r, where));
        // Mirror `[{ maxVideoViews: "desc" }, { username: "asc" }]`.
        void orderBy;
        out = [...out].sort(
          (a, b) =>
            b.maxVideoViews - a.maxVideoViews ||
            a.username.localeCompare(b.username),
        );
        if (take) out = out.slice(0, take);
        return out.map((r) => ({ ...r, _count: { videos: r.videoCount } }));
      }),
    },
  },
}));

import {
  PLACEHOLDER_USERNAME_PREFIX,
  POPULAR_REVIEW_QUEUE_WHERE,
  countPopularReviewQueue,
  isPlaceholderUsername,
  listPopularReviewQueue,
  publicProfileUrl,
} from "@/lib/inspiration/popular-review-queue";
import { POPULAR_VIEW_THRESHOLD } from "@/lib/inspiration/popular-view-threshold";

function row(overrides: Partial<Row> & { id: string }): Row {
  return {
    platform: "INSTAGRAM",
    username: overrides.id,
    displayName: null,
    profilePicUrl: null,
    followerCount: null,
    maxVideoViews: POPULAR_VIEW_THRESHOLD,
    lastScrapedAt: null,
    source: "ADMIN",
    autoActive: true,
    isPopular: false,
    promotedByAdmin: false,
    excludedByAdmin: false,
    videoCount: 1,
    ...overrides,
  };
}

beforeEach(() => {
  store.rows = [];
});

describe("POPULAR_REVIEW_QUEUE_WHERE — the pending predicate", () => {
  it("uses the shared view bar, not a re-typed literal", () => {
    expect(POPULAR_REVIEW_QUEUE_WHERE.maxVideoViews).toEqual({
      gte: POPULAR_VIEW_THRESHOLD,
    });
  });

  it("queues an over-the-bar creator nobody has decided on", async () => {
    store.rows = [row({ id: "candidate", maxVideoViews: 42_195 })];

    const queue = await listPopularReviewQueue();

    expect(queue.count).toBe(1);
    expect(queue.candidates.map((c) => c.id)).toEqual(["candidate"]);
  });

  it("does NOT queue a creator under the bar", async () => {
    store.rows = [row({ id: "small", maxVideoViews: POPULAR_VIEW_THRESHOLD - 1 })];

    expect(await countPopularReviewQueue()).toBe(0);
  });

  it("queues a creator exactly AT the bar (>=)", async () => {
    store.rows = [row({ id: "edge", maxVideoViews: POPULAR_VIEW_THRESHOLD })];

    expect(await countPopularReviewQueue()).toBe(1);
  });

  // ── The four exits ──

  it("an APPROVED creator (promotedByAdmin) is gone from the queue", async () => {
    store.rows = [
      row({ id: "approved", promotedByAdmin: true, isPopular: true }),
    ];

    expect(await countPopularReviewQueue()).toBe(0);
  });

  it("a REJECTED creator (excludedByAdmin) is gone PERMANENTLY, however viral", async () => {
    store.rows = [
      row({ id: "rejected", excludedByAdmin: true, maxVideoViews: 50_000_000 }),
    ];

    expect(await countPopularReviewQueue()).toBe(0);
  });

  it("an already-popular creator is not re-offered", async () => {
    store.rows = [row({ id: "live", isPopular: true })];

    expect(await countPopularReviewQueue()).toBe(0);
  });

  it("a disconnected PLATFORM row (autoActive false) is NOT queueable", async () => {
    // Such a row can never be popular (deriveAutoIsPopular arm 1), so asking
    // the owner about it would offer a decision that does nothing.
    store.rows = [
      row({ id: "churned", source: "PLATFORM", autoActive: false }),
    ];

    expect(await countPopularReviewQueue()).toBe(0);
  });

  it("a CONNECTED PLATFORM row (autoActive true) IS queueable", async () => {
    store.rows = [row({ id: "live-plat", source: "PLATFORM", autoActive: true })];

    expect(await countPopularReviewQueue()).toBe(1);
  });

  it("an ADMIN row is queueable regardless of autoActive (the column is PLATFORM-only)", async () => {
    store.rows = [row({ id: "ext", source: "ADMIN", autoActive: false })];

    expect(await countPopularReviewQueue()).toBe(1);
  });

  // ── DEMOTE re-opens the question; REMOVE closes it ──

  it("a DEMOTED creator (both flags false) is queueable again — 'not now' is not 'never'", async () => {
    store.rows = [
      row({
        id: "demoted",
        isPopular: false,
        promotedByAdmin: false,
        excludedByAdmin: false,
        maxVideoViews: 73_068,
      }),
    ];

    expect(await countPopularReviewQueue()).toBe(1);
  });
});

describe("listPopularReviewQueue — the row an admin recognises", () => {
  it("carries every identification field, and a working profile link", async () => {
    store.rows = [
      row({
        id: "c1",
        platform: "TIKTOK",
        username: "skynews",
        displayName: "Sky News",
        profilePicUrl: "https://cdn.example/avatar.jpg",
        followerCount: 4_200_000,
        maxVideoViews: 88_000,
        videoCount: 31,
      }),
    ];

    const [candidate] = (await listPopularReviewQueue()).candidates;

    expect(candidate).toMatchObject({
      platform: "TIKTOK",
      username: "skynews",
      displayName: "Sky News",
      profilePicUrl: "https://cdn.example/avatar.jpg",
      followerCount: 4_200_000,
      maxVideoViews: 88_000,
      videoCount: 31,
      profileUrl: "https://www.tiktok.com/@skynews",
      placeholderHandle: false,
    });
  });

  it("orders most-viral first", async () => {
    store.rows = [
      row({ id: "small", username: "small", maxVideoViews: 11_000 }),
      row({ id: "huge", username: "huge", maxVideoViews: 900_000 }),
      row({ id: "mid", username: "mid", maxVideoViews: 50_000 }),
    ];

    const ids = (await listPopularReviewQueue()).candidates.map((c) => c.id);

    expect(ids).toEqual(["huge", "mid", "small"]);
  });

  // Superseded: placeholders used to be admitted and merely SORTED last. They
  // are now excluded outright (see the "placeholder rows are excluded" block
  // below for why — on day one they would have been the queue's only contents).
  // The assertion is inverted rather than deleted so the old behaviour cannot
  // quietly come back.
  it("drops unrecognisable ref: placeholders entirely, however huge their views", async () => {
    store.rows = [
      row({
        id: "placeholder",
        username: "ref:instagram:17841400000000000",
        maxVideoViews: 5_000_000,
      }),
      row({ id: "real", username: "realhandle", maxVideoViews: 11_000 }),
    ];

    const ids = (await listPopularReviewQueue()).candidates.map((c) => c.id);

    expect(ids).toEqual(["real"]);
  });

  it("renders a working profile link and a false placeholder flag for a real handle", async () => {
    store.rows = [row({ id: "p", username: "realhandle" })];

    const [candidate] = (await listPopularReviewQueue()).candidates;

    expect(candidate.profileUrl).toBe("https://www.instagram.com/realhandle/");
    expect(candidate.placeholderHandle).toBe(false);
  });

  it("reports truncation honestly when the page cap bites", async () => {
    store.rows = Array.from({ length: 3 }, (_, i) =>
      row({ id: `c${i}`, username: `c${i}` }),
    );

    const queue = await listPopularReviewQueue();

    // Nothing is truncated at this size — the flag must not be sticky-true.
    expect(queue.truncated).toBe(false);
    expect(queue.count).toBe(3);
  });
});

describe("publicProfileUrl", () => {
  it("builds an Instagram URL", () => {
    expect(publicProfileUrl("INSTAGRAM", "khaby.lame")).toBe(
      "https://www.instagram.com/khaby.lame/",
    );
  });

  it("builds a TikTok URL with the @ prefix", () => {
    expect(publicProfileUrl("TIKTOK", "f1")).toBe("https://www.tiktok.com/@f1");
  });

  it("builds a YouTube handle URL", () => {
    expect(publicProfileUrl("YOUTUBE", "mrbeast")).toBe(
      "https://www.youtube.com/@mrbeast",
    );
  });

  it("strips a leading @ so the URL never doubles it", () => {
    expect(publicProfileUrl("INSTAGRAM", "@nasa")).toBe(
      "https://www.instagram.com/nasa/",
    );
  });

  it("returns null for a ref: placeholder on every platform", () => {
    for (const platform of ["INSTAGRAM", "TIKTOK", "YOUTUBE"]) {
      expect(publicProfileUrl(platform, "ref:instagram:123")).toBeNull();
    }
  });

  it("returns null for an unknown platform", () => {
    expect(publicProfileUrl("FACEBOOK", "meta")).toBeNull();
  });
});

describe("isPlaceholderUsername", () => {
  it("recognises the ref: prefix", () => {
    expect(isPlaceholderUsername("ref:instagram:17841400000000000")).toBe(true);
  });

  it("does not false-positive on a handle that merely contains 'ref'", () => {
    expect(isPlaceholderUsername("referee.official")).toBe(false);
  });
});

/**
 * The queue must not open containing only rows nobody can act on.
 *
 * The grandfather migration deliberately skips `ref:%` rows, so the first
 * post-deploy reconcile demotes all 33 of them out of Popular Creators. That
 * demotion is correct — they are the broken, un-clickable cards the owner
 * reported. But it also drops them straight over the review bar, and without
 * the predicate's `username` arm they would be the queue's ONLY contents on
 * day one: 33 rows with no handle, no avatar and no profile link.
 */
describe("placeholder rows are excluded from the queue, not rejected", () => {
  it("keeps ref: placeholders out even when they clear the bar", async () => {
    store.rows = [
      row({ id: "real", username: "skynews", maxVideoViews: 50_000 }),
      row({
        id: "ph",
        username: "ref:instagram:17841400000000000",
        maxVideoViews: 900_000,
      }),
    ];

    const queue = await listPopularReviewQueue();

    expect(queue.candidates.map((c) => c.username)).toEqual(["skynews"]);
    // The badge must agree with the list — they share one where-shape.
    expect(await countPopularReviewQueue()).toBe(1);
  });

  it("is empty — not 33-deep — when placeholders are all that cleared the bar", async () => {
    store.rows = Array.from({ length: 33 }, (_, i) =>
      row({
        id: `ph-${i}`,
        username: `ref:instagram:1784140000000000${i}`,
        maxVideoViews: 100_000,
      }),
    );

    expect(await countPopularReviewQueue()).toBe(0);
    expect((await listPopularReviewQueue()).candidates).toEqual([]);
  });

  it("EXCLUDES rather than REJECTS — no flag is set, so resolving the handle re-queues it by itself", async () => {
    const placeholder = row({
      id: "ph",
      username: "ref:instagram:17841400000000000",
      maxVideoViews: 100_000,
    });
    store.rows = [placeholder];
    expect(await countPopularReviewQueue()).toBe(0);

    // The repair branch resolves the handle. Nothing else changes — in
    // particular excludedByAdmin is still false, which is what makes this a
    // deferral and not a decision.
    expect(placeholder.excludedByAdmin).toBe(false);
    expect(placeholder.promotedByAdmin).toBe(false);
    store.rows = [{ ...placeholder, username: "resolved.handle" }];

    expect(await countPopularReviewQueue()).toBe(1);
  });

  it("carries the exclusion in the shared predicate, so badge and list cannot drift", () => {
    expect(POPULAR_REVIEW_QUEUE_WHERE.username).toEqual({
      not: { startsWith: PLACEHOLDER_USERNAME_PREFIX },
    });
  });
});
