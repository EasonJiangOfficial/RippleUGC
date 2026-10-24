/**
 * The deploy-time backfill — the half of the owner's ruling that attach-time
 * minting cannot reach.
 *
 * `auto-mint.ts` fires on attach events, so the ~2,125 rows that already had a
 * video when it shipped were left with no token and no way to get one. The
 * ruling is about ROWS ("on all Ripple rows if a Creator has a video attached
 * to the row"), so those rows get links too.
 *
 * Two properties matter more than the count and are the reason this runs
 * through `syncReviewLinkForPost` rather than its own UPDATE:
 *   - a DRY RUN writes nothing at all, and
 *   - a second run is a no-op, because a row that got a token drops out of the
 *     candidate set and the mint would KEEP it anyway.
 *
 * Runs against a stateful in-memory prisma mock (the same shape auto-mint.test
 * uses) so "nothing was written" is asserted on the stored rows, not on a spy.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => {
  const state = { rows: [] as Record<string, unknown>[] };
  /** Post ids whose mint should throw, to prove one bad row is survivable. */
  const explode = new Set<string>();

  /**
   * Honours the three operator shapes this module actually sends — `{not}`,
   * `{gt}`, and a bare equality. Deliberately NOT a permissive mock that
   * ignores unknown arms: the keyset walk IS the `{gt}` arm, so a mock that
   * silently dropped it would make the paging test pass without paging.
   */
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (v !== null && typeof v === "object") {
        const op = v as Record<string, unknown>;
        if ("not" in op) return row[k] !== op.not;
        if ("gt" in op) return String(row[k]) > String(op.gt);
        throw new Error(`fake prisma: unsupported operator on ${k}`);
      }
      return row[k] === v;
    });

  /**
   * ORDERING IS READ FROM `args.orderBy`, NEVER ASSUMED.
   *
   * This fake used to destructure `{ where, take }` and sort by id ascending
   * unconditionally. That made the paging test structurally incapable of
   * failing the property it claims to pin: deleting `orderBy: { id: "asc" }`
   * from the module left all ten tests green, because the MOCK was supplying
   * the ordering the keyset walk depends on. A keyset walk whose query returns
   * rows in arbitrary order re-reads and skips rows — and against a real
   * Postgres, an unordered `findMany` is exactly that.
   *
   * So: an absent or unsupported `orderBy` THROWS rather than defaulting.
   * Silently tolerating it is the whole failure mode being guarded against.
   */
  const orderRows = (
    rows: Record<string, unknown>[],
    orderBy: unknown,
  ): Record<string, unknown>[] => {
    if (orderBy == null) {
      throw new Error(
        "fake prisma: findMany without orderBy — the keyset walk needs a total order",
      );
    }
    const spec = orderBy as Record<string, unknown>;
    const keys = Object.keys(spec);
    if (keys.length !== 1 || (spec[keys[0]!] !== "asc" && spec[keys[0]!] !== "desc")) {
      throw new Error(
        `fake prisma: unsupported orderBy ${JSON.stringify(orderBy)}`,
      );
    }
    const key = keys[0]!;
    const dir = spec[key] === "desc" ? -1 : 1;
    return [...rows].sort(
      (a, b) => dir * String(a[key]).localeCompare(String(b[key])),
    );
  };

  const prisma = {
    scheduledPost: {
      findMany: vi.fn(
        async (args: {
          where: Record<string, unknown>;
          take?: number;
          orderBy?: unknown;
        }) => {
          const rows = orderRows(
            state.rows.filter((r) => matches(r, args.where)),
            args.orderBy,
          );
          return rows.slice(0, args.take ?? rows.length).map((r) => ({ id: r.id }));
        },
      ),
      findUnique: vi.fn(async (args: { where: { id: string } }) => {
        if (explode.has(args.where.id)) throw new Error("db exploded");
        const row = state.rows.find((r) => r.id === args.where.id) ?? null;
        return row ? { ...row } : null;
      }),
      updateMany: vi.fn(
        async (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const hit = state.rows.filter((r) => matches(r, args.where));
          for (const row of hit) Object.assign(row, args.data);
          return { count: hit.length };
        },
      ),
    },
  };
  return { state, explode, prisma };
});

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }));

import { runReviewLinkBackfill } from "@/lib/review-link/backfill";
import { REVIEW_TOKEN_RE } from "@/lib/review-link/constants";

function seed(id: string, over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id,
    videoId: `vid-${id}`,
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

const byId = (id: string) => h.state.rows.find((r) => r.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  h.state.rows = [];
  h.explode.clear();
});

describe("candidate set — rows with a video that never had a token", () => {
  it("counts a videoed, tokenless row and skips one that already has a token", async () => {
    seed("a");
    seed("b", { reviewPublicId: "c".repeat(32), reviewLinkVideoId: "vid-b" });

    const report = await runReviewLinkBackfill();
    expect(report.candidates).toBe(1);
  });

  it("skips a videoless row — the owner's criterion is a video on the row", async () => {
    seed("a", { videoId: null });

    expect((await runReviewLinkBackfill()).candidates).toBe(0);
  });

  it("leaves a REVOKED link alone — re-minting would make the off-switch decorative", async () => {
    seed("a", {
      reviewPublicId: "d".repeat(32),
      reviewLinkVideoId: "vid-a",
      reviewLinkRevokedAt: new Date("2026-07-01T00:00:00.000Z"),
    });

    const report = await runReviewLinkBackfill({ apply: true });
    expect(report.candidates).toBe(0);
    expect(byId("a").reviewPublicId).toBe("d".repeat(32));
    expect(byId("a").reviewLinkRevokedAt).not.toBeNull();
  });

  it("leaves an EXPIRED link alone — expiry is a live control, not a backlog", async () => {
    seed("a", {
      reviewPublicId: "e".repeat(32),
      reviewLinkVideoId: "vid-a",
      reviewLinkExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
    });

    const report = await runReviewLinkBackfill({ apply: true });
    expect(report.candidates).toBe(0);
    expect(byId("a").reviewPublicId).toBe("e".repeat(32));
  });
});

describe("dry run writes nothing", () => {
  it("reports the candidates and leaves every row untouched", async () => {
    seed("a");
    seed("b");

    const report = await runReviewLinkBackfill();

    expect(report.candidates).toBe(2);
    expect(report.applied).toBe(false);
    expect(report.outcomes).toEqual({});
    expect(byId("a").reviewPublicId).toBeNull();
    expect(byId("b").reviewPublicId).toBeNull();
    expect(h.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(h.prisma.scheduledPost.findUnique).not.toHaveBeenCalled();
  });
});

describe("apply", () => {
  it("mints a real token for every candidate", async () => {
    seed("a");
    seed("b");

    const report = await runReviewLinkBackfill({ apply: true });

    expect(report.applied).toBe(true);
    expect(report.outcomes).toEqual({ MINTED: 2 });
    expect(byId("a").reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    expect(byId("b").reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    // Provenance is recorded, so the very next attach hook reads the token as
    // belonging to THIS video and keeps it instead of rotating.
    expect(byId("a").reviewLinkVideoId).toBe("vid-a");
  });

  it("is idempotent — a second run finds nothing and changes nothing", async () => {
    seed("a");

    await runReviewLinkBackfill({ apply: true });
    const token = byId("a").reviewPublicId;

    const second = await runReviewLinkBackfill({ apply: true });

    expect(second.candidates).toBe(0);
    expect(byId("a").reviewPublicId).toBe(token);
  });

  it("honours the kill switches — a candidate is counted, then skipped", async () => {
    seed("a", { autoFeedbackOverride: false });
    seed("b", { user: { reviewLinksDisabled: true } });

    const report = await runReviewLinkBackfill({ apply: true });

    // Counted as candidates on purpose: the accounting is honest about rows the
    // gate then refuses, rather than a `where` clause hiding them.
    expect(report.candidates).toBe(2);
    expect(report.outcomes).toEqual({ SKIPPED_SWITCHED_OFF: 2 });
    expect(byId("a").reviewPublicId).toBeNull();
    expect(byId("b").reviewPublicId).toBeNull();
  });

  it("keeps going when one row's mint throws", async () => {
    seed("a");
    seed("b");
    h.explode.add("a");

    const report = await runReviewLinkBackfill({ apply: true });

    expect(report.failures).toEqual([
      { postId: "a", error: "db exploded" },
    ]);
    expect(report.outcomes).toEqual({ MINTED: 1 });
    expect(byId("b").reviewPublicId).toMatch(REVIEW_TOKEN_RE);
  });
});

describe("paging", () => {
  it("walks past the first batch by CURSOR — an offset would skip minted rows", async () => {
    // The mint removes a row from the candidate predicate, so a `skip`-based
    // page 2 would jump over an entire untouched batch. With ten rows and a
    // batch of three, an offset walk mints 3 then skips 3 and would leave four
    // rows dark; the cursor walk reaches all ten.
    //
    // SEEDED OUT OF ORDER on purpose. `id > lastSeen` is only a walk if the
    // query returns rows in id order; storage order is not id order in
    // Postgres, and the fake mirrors that by honouring `args.orderBy` and
    // nothing else. Seeding ascending would let a query that ordered by the
    // wrong column (or by nothing) still pass by accident.
    for (const i of [7, 2, 9, 0, 5, 3, 8, 1, 6, 4]) seed(`row-${i}`);

    const report = await runReviewLinkBackfill({ apply: true, batchSize: 3 });

    expect(report.candidates).toBe(10);
    expect(report.outcomes).toEqual({ MINTED: 10 });
    for (let i = 0; i < 10; i++) {
      expect(byId(`row-${i}`).reviewPublicId).toMatch(REVIEW_TOKEN_RE);
    }
  });

  it("asks the database for an ORDERED read — a keyset walk has no meaning without one", async () => {
    // Pinned directly as well as structurally: the fake throws on a missing
    // `orderBy`, and this says WHICH order, so a change to `desc` or to another
    // column has to be a deliberate edit to this line rather than a silent one.
    seed("a");

    await runReviewLinkBackfill();

    expect(h.prisma.scheduledPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { id: "asc" } }),
    );
  });

  it("stops at --limit", async () => {
    for (let i = 0; i < 10; i++) seed(`row-${i}`);

    const report = await runReviewLinkBackfill({
      apply: true,
      batchSize: 3,
      limit: 4,
    });

    expect(report.candidates).toBe(4);
    expect(report.outcomes).toEqual({ MINTED: 4 });
  });
});
