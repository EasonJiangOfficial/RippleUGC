/**
 * THE TRIAL METER'S WINDOW — `createdAt >= creatorTrialGrantedAt`.
 *
 * ═══ ⛔ SUPERSESSION #2, 2026-08-31 — THE IN-FLIGHT METER IS DELETED ════════
 * This file was written around `countTrialPostsInFlight` (lib/plan.ts): the
 * SCHEDULED / PENDING_APPROVAL / PUBLISHING half of the trial's post budget.
 * Supersession #1 (earlier the same day) retargeted its assertions from
 * `canCreatePost` — which stopped counting posts when the trial narrowed to the
 * clock alone — onto `getPlanStatus`'s `trial.postsUsed` / `postsRemaining`,
 * which still reported the number.
 *
 * That reporting surface is now gone too. `trial.postsUsed`, `trialPostsUsed`,
 * `postsLimit`, `trialPostsLimit` and `postsRemaining` had no reader left in
 * app/, components/, lib/, e2e/ or the harnesses once the sidebar rail became a
 * day countdown, so they were removed from `GET /api/user/plan` along with the
 * `scheduledPost.count` that fed them on every plan fetch.
 *
 * ⚠️ NOTHING IS DROPPED SILENTLY. Every property this file held either survives
 * below or is ALREADY pinned, on a live subject, by a named suite:
 *
 *   · the WINDOW itself (pre-grant history is not attributed to a fresh trial;
 *     a null marker counts the lifetime and sends NO `createdAt` filter; the
 *     column is the immutable `createdAt` and never `updatedAt`)
 *       → `lib/__tests__/trial-posts.test.ts`, against
 *         `countTrialPostsPublished` — the SETTLED counter, still read by the
 *         admin roster and the worker's trial nudge.
 *   · "the count is a COUNTER, not a gate" at every boundary
 *       → `lib/__tests__/trial-five-posts-is-not-a-bound.test.ts`.
 *
 *   · what is KEPT HERE is the half neither of those owns: the ADMISSION path,
 *     fed the exact production fixture that used to wall people — a migrated
 *     creator whose queue holds stale IN-FLIGHT rows from before their grant.
 *     Those statuses are precisely what the deleted meter counted, so if a
 *     post-count ceiling is ever reintroduced on `canCreatePost` this is the
 *     file that fails.
 *
 * ⛔ DO NOT retarget these a third time onto a counter that does not count
 * in-flight rows. `countTrialPostsPublished` reads PUBLISHED / PARTIALLY_
 * PUBLISHED only; asserting an in-flight fixture against it would pass for the
 * wrong reason and pin nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    scheduledPost: { count: vi.fn() },
    campaign: { count: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/session", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/stripe", () => ({ stripe: {}, planForPriceId: vi.fn() }));

import { canCreatePost } from "@/lib/plan";
import { TRIAL_FREE_POSTS } from "@/lib/trial-gate";

const DAY = 24 * 60 * 60 * 1000;
const IN_SIX_DAYS = new Date(Date.now() + 6 * DAY);
/** Cutover: the migration script stamped the grant a moment ago. */
const GRANTED_NOW = new Date(Date.now() - 60_000);
/** A year of honest use, all of it BEFORE the trial was granted. */
const LONG_AGO = new Date(Date.now() - 365 * DAY);

interface FakePost {
  status: string;
  createdAt: Date;
}

const rows = (n: number, status: string, createdAt: Date): FakePost[] =>
  Array.from({ length: n }, () => ({ status, createdAt }));

/**
 * A `scheduledPost.count` double that HONOURS the where clause it is given, so
 * these tests prove behaviour rather than assert query shape. The daily-quota
 * count carries no `status` filter and is not the trial meter — it reads 0.
 */
function countingOver(fixture: readonly FakePost[]) {
  return async (args: {
    where?: { status?: { in?: string[] }; createdAt?: { gte?: Date } };
  }) => {
    const statuses = args?.where?.status?.in;
    if (!statuses) return 0;
    const gte = args.where?.createdAt?.gte;
    return fixture.filter(
      (r) =>
        statuses.includes(r.status) &&
        (!gte || r.createdAt.getTime() >= gte.getTime()),
    ).length;
  };
}

function mockUser(overrides: Record<string, unknown> = {}) {
  prismaMock.user.findUnique.mockResolvedValue({
    plan: "MAX",
    planExpiresAt: null,
    trialEndsAt: IN_SIX_DAYS,
    trialCampaignsUsed: 0,
    trialDecisionMade: false,
    stripeSubscriptionId: null,
    managedByVa: null,
    creatorTrialGrantedAt: GRANTED_NOW,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.campaign.count.mockResolvedValue(0);
  prismaMock.user.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.scheduledPost.count.mockResolvedValue(0);
});

// ═══════════════════════════════════════════════════════════════════════════
// THE REGRESSION — the production shape that walled migrated creators
// ═══════════════════════════════════════════════════════════════════════════
describe("a migrated creator with pre-migration in-flight rows is NOT walled", () => {
  it("admits the first post when 6 stale queued rows predate the trial grant", async () => {
    // The exact production shape: a pre-V2 creator whose queue still holds six
    // rows from before cutover, granted a fresh trial seconds ago. They have
    // consumed NOTHING of this trial. Under the old meter an unscoped in-flight
    // count read 6, cleared TRIAL_FREE_POSTS, and refused their very first post.
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver([
        ...rows(2, "SCHEDULED", LONG_AGO),
        ...rows(2, "PENDING_APPROVAL", LONG_AGO),
        ...rows(2, "PUBLISHING", LONG_AGO),
      ]),
    );

    const result = await canCreatePost("u1");

    expect(result.allowed).toBe(true);
  });

  it("does not tell them they posted all 5 videos of a trial they just got", async () => {
    mockUser();
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS + 1, "SCHEDULED", LONG_AGO)),
    );

    const result = await canCreatePost("u1");
    const reason = result.allowed === false ? result.reason : "";

    expect(result.allowed).toBe(true);
    expect(reason).not.toMatch(/posted all/i);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE OTHER DIRECTION — a GENUINE trial commitment is not a refusal either
// ═══════════════════════════════════════════════════════════════════════════
//
// ⬅️ RETARGETED 2026-08-31 (supersession #1): these cases asserted a REFUSAL at
// five, and the owner deleted that refusal (*"theres no 5 posts and the trial
// is over, the person can use normal api posting"*). Supersession #2 drops the
// COUNTER assertions that rode alongside them — the payload fields are gone —
// and keeps the admission half, which is the half with a live subject.
describe("in-flight rows INSIDE the window do not refuse anything either", () => {
  const GRANTED_TWO_DAYS_AGO = new Date(Date.now() - 2 * DAY);
  const SINCE_GRANT = new Date(Date.now() - DAY);

  it("⛔ admits the 6th when 5 are already queued inside the trial window", async () => {
    // ⛳ THE OWNER'S CASE, at the in-flight boundary this file owns. These five
    // ARE this trial's own commitments — not stale history — so the case above
    // cannot be what makes this pass.
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", SINCE_GRANT)),
    );

    const result = await canCreatePost("u1");
    expect(result.allowed).toBe(true);
  });

  it("admits at 4 queued too — no count anywhere near the boundary refuses", async () => {
    mockUser({ creatorTrialGrantedAt: GRANTED_TWO_DAYS_AGO });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS - 1, "SCHEDULED", SINCE_GRANT)),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("admits a null-marker account holding 5 in-flight rows of ANY age", async () => {
    // Null is the FRESH-SIGNUP shape, whose entire history IS its trial window
    // — the widest possible reading of the meter. Even there, nothing refuses.
    mockUser({ creatorTrialGrantedAt: null });
    prismaMock.scheduledPost.count.mockImplementation(
      countingOver(rows(TRIAL_FREE_POSTS, "SCHEDULED", LONG_AGO)),
    );

    expect((await canCreatePost("u1")).allowed).toBe(true);
  });

  it("GUARDS THE GUARD: the clock still refuses, so this is not a dead gate", async () => {
    // Without this, `canCreatePost` could have stopped refusing ANYTHING and
    // every case above would still be green. The trial ends on the clock.
    mockUser({ trialEndsAt: new Date(Date.now() - DAY) });
    prismaMock.scheduledPost.count.mockImplementation(countingOver([]));

    const result = await canCreatePost("u1");
    expect(result.allowed).toBe(false);
  });
});
