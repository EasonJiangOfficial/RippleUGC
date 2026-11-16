/**
 * Unit tests for lib/worker/roles.ts — the pure core of env-gated WORKER_ROLES
 * registration.
 *
 * Covers:
 *  - parseWorkerRoles: default-ALL (unset/empty/whitespace), exact subsets,
 *    case/whitespace tolerance, dedup, empty-token skipping, and fail-loud on
 *    unknown tokens.
 *  - Coverage invariants: every BullMQ queue registered under worker/ is owned
 *    exactly once (ROLE_QUEUES ∪ SEPARATE_ENTRYPOINT_QUEUES, no orphan/dupe),
 *    and every STALE_THRESHOLDS heartbeat service has a HEARTBEAT_OWNER.
 *
 * roles.ts is intentionally side-effect-free so it imports cleanly here (unlike
 * worker/index.ts, which registers crons/BullMQ workers at import time).
 */
import { describe, it, expect } from "vitest";
import {
  parseWorkerRoles,
  ALL_ROLES,
  ROLE_QUEUES,
  SEPARATE_ENTRYPOINT_QUEUES,
  HEARTBEAT_OWNER,
  type WorkerRole,
} from "@/lib/worker/roles";
import { STALE_THRESHOLDS } from "@/lib/worker-heartbeat";

const EVERY_ROLE: readonly WorkerRole[] = [
  "publish",
  "warmup",
  "scrape",
  "enrich",
  "housekeeping",
];

/** Assert `set` contains EXACTLY `expected` and nothing else. */
function expectExactly(set: Set<WorkerRole>, expected: WorkerRole[]): void {
  expect([...set].sort()).toEqual([...expected].sort());
  for (const role of EVERY_ROLE) {
    expect(set.has(role)).toBe(expected.includes(role));
  }
}

describe("parseWorkerRoles — default is ALL (backward-compat hard rail)", () => {
  it("undefined => ALL roles", () => {
    expectExactly(parseWorkerRoles(undefined), [...EVERY_ROLE]);
  });

  it("empty string => ALL roles", () => {
    expectExactly(parseWorkerRoles(""), [...EVERY_ROLE]);
  });

  it("whitespace-only => ALL roles", () => {
    expectExactly(parseWorkerRoles("   "), [...EVERY_ROLE]);
  });

  it("commas/whitespace with no real tokens (',,,' , ' , ') => ALL roles", () => {
    expectExactly(parseWorkerRoles(",,,"), [...EVERY_ROLE]);
    expectExactly(parseWorkerRoles(" , "), [...EVERY_ROLE]);
  });

  it("returns a FRESH set — mutating the result must not mutate ALL_ROLES", () => {
    const parsed = parseWorkerRoles(undefined);
    parsed.delete("publish");
    expect(parsed.has("publish")).toBe(false);
    // Canonical ALL_ROLES is unaffected.
    expect(ALL_ROLES.has("publish")).toBe(true);
    expect(ALL_ROLES.size).toBe(5);
    // A subsequent parse still yields the full set.
    expect(parseWorkerRoles(undefined).size).toBe(5);
  });
});

describe("parseWorkerRoles — explicit subsets", () => {
  it("'publish' => exactly {publish}", () => {
    expectExactly(parseWorkerRoles("publish"), ["publish"]);
  });

  it("'publish,housekeeping' => exactly those two", () => {
    expectExactly(parseWorkerRoles("publish,housekeeping"), [
      "publish",
      "housekeeping",
    ]);
  });

  it("' Publish ,HOUSEKEEPING ' => case/whitespace tolerant", () => {
    expectExactly(parseWorkerRoles(" Publish ,HOUSEKEEPING "), [
      "publish",
      "housekeeping",
    ]);
  });

  it("'publish,,publish' => dedups + ignores empty tokens => {publish}", () => {
    expectExactly(parseWorkerRoles("publish,,publish"), ["publish"]);
  });

  it("'warmup,scrape,enrich' => exactly those three (others absent)", () => {
    const set = parseWorkerRoles("warmup,scrape,enrich");
    expectExactly(set, ["warmup", "scrape", "enrich"]);
    expect(set.has("publish")).toBe(false);
    expect(set.has("housekeeping")).toBe(false);
  });
});

describe("parseWorkerRoles — fail-loud on unknown tokens", () => {
  it("'publish,bogus' THROWS, naming 'bogus' and listing valid roles", () => {
    expect(() => parseWorkerRoles("publish,bogus")).toThrow(/bogus/);
    // Message must also enumerate the valid roles so an operator can self-fix.
    try {
      parseWorkerRoles("publish,bogus");
      throw new Error("expected parseWorkerRoles to throw");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain("bogus");
      for (const role of EVERY_ROLE) expect(msg).toContain(role);
    }
  });

  it("'bogus' (single unknown) THROWS", () => {
    expect(() => parseWorkerRoles("bogus")).toThrow(/bogus/);
  });

  it("a typo of a real role ('publsh') THROWS (no fuzzy match)", () => {
    expect(() => parseWorkerRoles("publsh")).toThrow(/publsh/);
  });

  it("case-normalized unknown ('  BOGUS ') THROWS with the normalized token", () => {
    expect(() => parseWorkerRoles("  BOGUS ")).toThrow(/bogus/);
  });
});

describe("coverage invariant — every worker/ BullMQ queue is owned exactly once", () => {
  // The GROUND-TRUTH list of every `new Worker("<name>")` queue registered
  // anywhere under worker/, enumerated as a literal (per the recon map):
  //   20 registered by worker/index.ts (directly or via role-gated requires)
  //   + generate-portfolio (worker/portfolio.ts).
  // NOTE (2026-07-12): warmup-session (worker/warmup.ts) was removed — the
  // automated warmup bot was deleted per owner decision (VAs do warmups).
  // A later Tier B cleanup also removed the engagement-session worker (its
  // only producer route was already permanently dead).
  const ALL_KNOWN_QUEUES: readonly string[] = [
    // index.ts direct workers
    "publish-post",
    "match-videos",
    "stripe-connect-payouts",
    "wise-batch-payouts",
    "drive-watch",
    "failed-account-refresh",
    "post-reminder",
    // scrape.ts
    "scrape-creator",
    "transcribe-video",
    // video-mirror.ts — lazy play-triggered S3 mirror, gated on `scrape`
    // because it is a platform-CDN byte fetch (same class of outbound work).
    "inspiration-video-mirror",
    // …and its speculative sibling pool, registered by the SAME module. Two
    // queues rather than one priority level because priority orders the fetch
    // but cannot evict a job already holding a slot — a live play must never
    // wait on warm work draining. See lib/queue.ts#VIDEO_MIRROR_WARM_QUEUE_NAME.
    "inspiration-video-mirror-warm",
    // video-import.ts — background Drive / file-URL import (scrape).
    "video-import",
    // single-worker side-effect modules
    "trend-ingest",
    "trend-enrich",
    "fetch-example-video",
    "media-url-backfill",
    "popular-creator-metric-refresh",
    "popular-creator-enrich",
    "popular-creator-daily-sync",
    "inspiration-ask",
    "format-discover",
    // public-handle-first-scrape.ts — a tracking-only account's first scrape.
    "public-handle-first-scrape",
    "email-outbox",
    // lesson-transcode.ts — server-side re-encode of course lesson videos to a
    // web rendition (1080p/30fps/H.264/+faststart). Housekeeping, not scrape:
    // it is CPU-bound x264 and must not share cores with the user-facing mirror
    // pools. See lib/worker/roles.ts#ROLE_QUEUES.
    "lesson-transcode",
    // Discord trending-drops (U7, tmp/PLAN-discord-trending-drops.md §6.2) —
    // ONE queue, concurrency 1, shared by the scheduled sweep AND /trending.
    "discord-trend-drop",
    // filmstrip.ts — the cover picker's server-rendered frames. Housekeeping
    // because ffmpeg already runs on that service, but note it is the OPPOSITE
    // shape to lesson-transcode above: a creator IS waiting on it, and it is
    // cheap (seeked single-frame grabs that range-read the source rather than
    // downloading it). See lib/posts/filmstrip.ts.
    "video-filmstrip",
    // cover-still.ts — ONE JPEG of the creator's chosen cover frame, for the
    // BOOSTED (Sheet) rail. Same role and same shape as the filmstrip above; a
    // boosted post never reaches the publish worker, where the crop render
    // lives, so the partner's cover has to be cut here.
    "cover-still",
    // separate entrypoints
    "generate-portfolio",
  ];

  const flatRoleQueues = EVERY_ROLE.flatMap((r) => ROLE_QUEUES[r]);
  const owned = [...flatRoleQueues, ...SEPARATE_ENTRYPOINT_QUEUES];

  // 20 → 21: worker/video-mirror.ts now registers a SECOND Worker for the
  // speculative warm-at-ingest pool (`inspiration-video-mirror-warm`).
  // 21 → 22 (2026-08-02): worker/lesson-transcode.ts registers `lesson-transcode`.
  // 22 → 21: the ULTRA plan was deleted, taking the `va-warmup-reminder` queue
  // with it (it was hard-gated on plan ULTRA at enqueue and at fire time).
  // 21 → 22 (2026-08-26, the V2 catch-up merge): "discord-trend-drop", the
  // BullMQ queue behind the Discord trending-drop sweep and its resume tick.
  // Both crons were dropped by the merge and are re-registered in
  // worker/index.ts; the queue they feed is counted here.
  // 22 → 23 (2026-09-01): "video-filmstrip", registered by worker/filmstrip.ts
  // so the cover picker's frames are cut by ffmpeg on the worker instead of
  // being decoded by a browser that cannot open `video/quicktime`.
  // 23 → 24 (2026-09-01): "cover-still", registered by worker/cover-still.ts —
  // the boosted handoff Sheet's `cover_url` needs a real image, and a boosted
  // post never reaches the publish worker where the crop render already runs.
  // 24 → 25: bounded delayed retries for failed PFM account feeds only.
  // 25 → 26 (2026-11-05): "public-handle-first-scrape", registered by
  // worker/public-handle-first-scrape.ts on enrich.
  // 26 → 27 (2026-11-15): "video-import", registered by
  // worker/video-import.ts on scrape.
  it("index.ts registers exactly 27 queues across ROLE_QUEUES", () => {
    expect(flatRoleQueues.length).toBe(27);
  });

  it("every known queue is owned by exactly one place (no orphan)", () => {
    for (const q of ALL_KNOWN_QUEUES) {
      const hits = owned.filter((x) => x === q);
      expect(hits.length, `queue "${q}" must be owned exactly once`).toBe(1);
    }
  });

  it("no queue is owned in more than one role / list (no dupe)", () => {
    const seen = new Set<string>();
    for (const q of owned) {
      expect(seen.has(q), `queue "${q}" owned more than once`).toBe(false);
      seen.add(q);
    }
    // ROLE_QUEUES and SEPARATE are disjoint.
    for (const q of SEPARATE_ENTRYPOINT_QUEUES) {
      expect(flatRoleQueues.includes(q)).toBe(false);
    }
  });

  it("ROLE_QUEUES ∪ SEPARATE has no phantom entry outside the known set", () => {
    for (const q of owned) {
      expect(ALL_KNOWN_QUEUES.includes(q), `unexpected queue "${q}"`).toBe(true);
    }
    // and every known queue is accounted for
    expect(owned.slice().sort()).toEqual([...ALL_KNOWN_QUEUES].sort());
  });
});

describe("coverage invariant — every heartbeat service has an owner role", () => {
  it("every STALE_THRESHOLDS ServiceName key has a HEARTBEAT_OWNER entry", () => {
    const serviceKeys = Object.keys(STALE_THRESHOLDS);
    // Sanity: STALE_THRESHOLDS is non-trivial.
    expect(serviceKeys.length).toBeGreaterThanOrEqual(20);
    for (const svc of serviceKeys) {
      expect(
        HEARTBEAT_OWNER[svc as keyof typeof HEARTBEAT_OWNER],
        `heartbeat service "${svc}" has no HEARTBEAT_OWNER role`,
      ).toBeDefined();
    }
  });

  it("HEARTBEAT_OWNER has no phantom service not in STALE_THRESHOLDS", () => {
    const serviceKeys = new Set(Object.keys(STALE_THRESHOLDS));
    for (const svc of Object.keys(HEARTBEAT_OWNER)) {
      expect(serviceKeys.has(svc), `phantom heartbeat owner "${svc}"`).toBe(true);
    }
  });

  it("each heartbeat has a worker role, except the explicit independent Vercel observer", () => {
    for (const [service, role] of Object.entries(HEARTBEAT_OWNER)) {
      if (service === "heartbeat-monitor-vercel") expect(role).toBe("vercel-cron");
      else expect(EVERY_ROLE.includes(role as WorkerRole)).toBe(true);
    }
  });

  it("every role owns at least one queue OR one heartbeat (no dead role)", () => {
    for (const role of EVERY_ROLE) {
      const ownsQueue = ROLE_QUEUES[role].length > 0;
      const ownsHeartbeat = Object.values(HEARTBEAT_OWNER).includes(role);
      expect(ownsQueue || ownsHeartbeat, `role "${role}" owns nothing`).toBe(true);
    }
  });
});
