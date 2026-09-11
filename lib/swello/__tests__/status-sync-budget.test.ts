/**
 * The status sweep's PER-TICK PROVIDER BUDGET, and what it may hide.
 *
 * `syncSwelloPostStatuses` picks up to `maxOperations` candidates and is allowed
 * `maxRequests` provider GETs for the WHOLE tick. Two things were wrong with the
 * way that ceiling was spent and enforced:
 *
 *  · It was one candidate's allowance in practice. In the unfiltered fallback
 *    (the partner never promised the `client_reference` GET filter) the first
 *    candidate paginates until the ceiling is gone and the loop breaks, so a
 *    batch of ten was observed one row per tick. Rotation by `statusCheckedAt`
 *    does reach the siblings on LATER ticks — this is fairness inside a tick,
 *    not starvation across them — but a tick that can afford six reads should
 *    not spend all six looking at one row.
 *
 *  · The ceiling `6` was written twice, once in `readSwelloStatusObservation`
 *    and once in `syncSwelloPostStatuses`. If they ever disagreed, the inner
 *    `throw new Error("Invalid status read budget")` landed in the sweep's own
 *    `catch`, which treats anything it catches as a provider read failure: the
 *    row rotated with `STATUS:READ_FAILED` forever and nothing ever said the
 *    budget was wrong. `lib/swello/metrics-sync.ts` already draws that line
 *    (`if (!(error instanceof SwelloError)) throw error`); this lane now does too.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));

const m = vi.hoisted(() => ({ tx: vi.fn(), posts: vi.fn(), config: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (cb: unknown) => m.tx(cb) } }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): the sweep asks
// `swelloSweepConfig()`/`swelloSweepEnabled()` — the ONE admin kill switch
// (`SiteSettings.swelloEnabled`) plus a credential — instead of
// `SWELLO_STATUS_SYNC_ENABLED` plus `swelloConfig()`. Same two questions, one
// of them no longer an env var.
vi.mock("../config", () => ({
  swelloSweepConfig: async () => (swelloSwitch.enabled ? m.config() : null),
  swelloSweepEnabled: async () => swelloSwitch.enabled && m.config() !== null,
}));
vi.mock("../client", () => ({
  SwelloClient: class {
    posts(input: unknown) {
      return m.posts(input);
    }
  },
}));

import { SwelloError } from "../errors";
import {
  SWELLO_STATUS_BUDGET_LIMITS,
  readSwelloStatusObservation,
  syncSwelloPostStatuses,
} from "../status-sync";

const budget = { maxOperations: 10, maxRequests: 6, maxDurationMs: 30_000 };

const candidate = (id: string) => ({
  id,
  version: 1,
  scheduledPostId: `sp-${id}`,
  accountMappingId: `am-${id}`,
  clientReference: `ref-${id}`,
  remoteAccountId: 8101,
  remoteContentId: 8201,
  remotePostId: `instagram_${id}`,
  scheduledPost: { userId: "owner", campaignId: null },
  accountMapping: { platform: "INSTAGRAM", creatorMappingId: "cm", connectedAccountId: "ca" },
});

/** Every page says `has_more` with a NEW cursor, so a scan only ever ends when
 * the candidate's own request share runs out — the fallback-pagination shape. */
let cursor = 0;
const endlessFeed = async () => ({
  data: { object: "list", total: 0, has_more: true, next_cursor: `c${++cursor}`, metrics_as_of: null, posts: [] },
});

/** First `$transaction` is candidate discovery; every later one is a persist,
 * whose body needs a live Postgres. The sweep only branches on its verdict. */
function withCandidates(ids: string[]) {
  let discovered = false;
  m.tx.mockImplementation(async () => {
    if (discovered) return "unresolved";
    discovered = true;
    return ids.map(candidate);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  cursor = 0;
  swelloSwitch.enabled = true;
  m.config.mockReturnValue({ apiKey: "synthetic" });
  m.posts.mockImplementation(endlessFeed);
  withCandidates(["a"]);
});
afterEach(() => vi.unstubAllEnvs());

it("shares the tick's request ceiling across the batch instead of spending it all on the first row", async () => {
  withCandidates(["a", "b", "c"]);
  const result = await syncSwelloPostStatuses({}, budget);
  // Six requests, three candidates: two reads each. Before the share, candidate
  // "a" took all six and "b"/"c" were not looked at in this tick at all.
  expect(result.requests).toBe(6);
  expect(result.checked).toBe(3);
});

it("still gives a lone candidate the whole ceiling — the share must not over-correct", async () => {
  const result = await syncSwelloPostStatuses({}, budget);
  expect(result).toMatchObject({ checked: 1, requests: 6 });
});

it("hands an early finisher's unused share to the candidates after it", async () => {
  withCandidates(["a", "b"]);
  // "a" completes on its first page; "b" then gets everything that is left.
  m.posts
    .mockImplementationOnce(async () => ({
      data: { object: "list", total: 0, has_more: false, next_cursor: null, metrics_as_of: null, posts: [] },
    }))
    .mockImplementation(endlessFeed);
  const result = await syncSwelloPostStatuses({}, budget);
  expect(result).toMatchObject({ checked: 2, requests: 6 });
});

it("has ONE definition of the per-tick provider ceiling, enforced on both sides", async () => {
  expect(SWELLO_STATUS_BUDGET_LIMITS.maxRequests).toBe(6);
  const over = SWELLO_STATUS_BUDGET_LIMITS.maxRequests + 1;
  await expect(
    readSwelloStatusObservation({
      clientFor: () => ({ posts: m.posts }),
      identity: {
        clientReference: "ref",
        platform: "INSTAGRAM",
        remotePostId: "instagram_a",
        remoteAccountId: 8101,
        remoteContentId: 8201,
      },
      deadline: Date.now() + 1000,
      maxRequests: over,
    }),
  ).rejects.toThrow("Invalid status read budget");
  await expect(syncSwelloPostStatuses({}, { ...budget, maxRequests: over })).rejects.toThrow(
    "Invalid status sync budget",
  );
});

it("does not launder an internal failure into a rotated STATUS:READ_FAILED", async () => {
  m.posts.mockRejectedValue(new Error("internal invariant"));
  await expect(syncSwelloPostStatuses({}, budget)).rejects.toThrow("internal invariant");
});

it("still rotates a PROVIDER failure rather than crashing the tick", async () => {
  withCandidates(["a", "b"]);
  m.posts.mockRejectedValue(new SwelloError("HTTP", "READ_FAILED", 500));
  const result = await syncSwelloPostStatuses({}, budget);
  expect(result).toMatchObject({ checked: 2, requests: 2 });
});
