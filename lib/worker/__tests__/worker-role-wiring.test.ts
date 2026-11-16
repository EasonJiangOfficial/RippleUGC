/**
 * Source-scanning guard: worker/index.ts role gates must match ROLE_QUEUES.
 *
 * ## Why this file exists
 *
 * PR #791 (lib/worker/roles.ts) role-gated every registration site in
 * worker/index.ts: originally 7 `new Worker(` sites (now 6 — the Tier B
 * warmup-strip cleanup removed the engagement-session worker), 11 role-gated
 * `require()` calls, 40 cron registrations, and 2 gated boot IIFEs — all
 * keyed off ROLE_QUEUES / the `roles` set parsed from WORKER_ROLES.
 *
 * The existing lib/worker/__tests__/worker-roles.test.ts only cross-checks
 * ROLE_QUEUES / HEARTBEAT_OWNER against hardcoded literals — it never reads
 * worker/index.ts. Two independent verifiers proved the resulting gap with a
 * live mutation: flipping ONE worker's gate (match-videos from `publish` to
 * `enrich`) left the entire suite green, because nothing actually reads
 * index.ts and checks the gate token used at each construction site against
 * what ROLE_QUEUES says should be there. A future mis-gate, or an entirely
 * new ungated registration, would ship silently the same way.
 *
 * This file reads worker/index.ts AS TEXT (readFileSync, same convention as
 * worker/__tests__/refresh-orchestrator-cron.test.ts) and asserts every
 * registration site carries the gate ROLE_QUEUES says it should. It is a
 * pragmatic string/regex scan, not an AST parse — by design, anchored on
 * stable tokens (`new Worker(`, `roles.has("role")`, `publishActive`,
 * `cron.schedule(`, `require("./module")`) so an unrelated refactor (renamed
 * local variable, moved comment) does not make it flaky. Every pinned literal
 * below documents exactly what change is expected to update it.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ALL_ROLES, ROLE_QUEUES, type WorkerRole } from "@/lib/worker/roles";

const WORKER_INDEX_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "worker",
  "index.ts",
);
const src = readFileSync(WORKER_INDEX_PATH, "utf8");
const lines = src.split("\n");

it("registers delayed failed-account retries only on the scrape replica", () => {
  // Match the complete gate, including its close brace: neither startup nor
  // shutdown registration may drift outside the scrape-only block.
  const gatedRetry = /if\s*\(roles\.has\("scrape"\)\)\s*\{\s*const\s+(\w+)\s*=\s*startAccountRefreshRetryWorker\(\);\s*installRetryShutdown\(\{\s*close:\s*\(\)\s*=>\s*\1\.shutdown\(\)\s*\}\);\s*\}/;
  expect(gatedRetry.test(src)).toBe(true);
  // A second ungated registration must fail even if the valid block remains.
  const outsideGate = src.replace(gatedRetry, "");
  expect(/\bstartAccountRefreshRetryWorker\s*\(/.test(outsideGate)).toBe(false);
  const retryVariable = src.match(gatedRetry)![1];
  expect(new RegExp(`\\b${retryVariable}\\.shutdown\\s*\\(`).test(outsideGate)).toBe(false);
  expect(ROLE_QUEUES.scrape).toContain("failed-account-refresh");
});

// Derived from roles.ts (the actual source of truth), NOT re-hardcoded here —
// this file's job is to check index.ts against roles.ts, not to maintain a
// third independent list of role names.
const EVERY_ROLE: readonly WorkerRole[] = [...ALL_ROLES];

/** queue name -> owning role, derived from ROLE_QUEUES. */
const QUEUE_OWNER: Record<string, WorkerRole> = {};
for (const role of EVERY_ROLE) {
  for (const q of ROLE_QUEUES[role]) QUEUE_OWNER[q] = role;
}

// ─── 1. `new Worker(` construction sites ─────────────────────────────────────

interface WorkerSite {
  varName: string;
  gateExpr: string;
  lineNo: number;
  queueName: string | null;
}

function extractWorkerSites(): WorkerSite[] {
  // A real construction site is a top-level `const X = <gate> new Worker`
  // declaration. This intentionally excludes the doc-comment at index.ts:407
  // that mentions `new Worker("publish-post")` in backticks (comment lines
  // don't match the `const ... =` shape).
  const declRe = /^const\s+(\w+)\s*=\s*(.*new Worker)\b/;
  const sites: WorkerSite[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/new Worker\b/.test(line)) continue;
    const trimmed = line.trim();
    if (trimmed.startsWith("//")) continue;
    const m = trimmed.match(declRe);
    if (!m) continue;
    const varName = m[1];
    const gateExpr = m[2];

    // Queue name is the first string literal after `new Worker` — on the
    // same line (e.g. `new Worker("drive-watch",`) or one of the next few
    // lines (e.g. `new Worker<PublishJobData>(\n  "publish-post",`).
    let queueName: string | null = null;
    for (let j = i; j < Math.min(i + 4, lines.length); j++) {
      const searchIn =
        j === i ? line.slice(line.indexOf("new Worker")) : lines[j];
      const qm = searchIn.match(/"([a-z0-9-]+)"/);
      if (qm) {
        queueName = qm[1];
        break;
      }
    }
    sites.push({ varName, gateExpr, lineNo: i + 1, queueName });
  }
  return sites;
}

describe("worker/index.ts — new Worker( sites are gated per ROLE_QUEUES", () => {
  const sites = extractWorkerSites();

  it("finds exactly 7 new Worker( construction sites — pinned; update ONLY when a queue is added to/removed from ROLE_QUEUES (and update ROLE_QUEUES + this count together)", () => {
    // Cross-check: every non-comment line mentioning `new Worker` must have
    // been parsed as a site above. If this ever diverges from sites.length,
    // the regex failed to parse a real construction site — that is a defect
    // in THIS test, not license to silently accept an unparsed site.
    const rawLines = lines.filter(
      (l) => /new Worker\b/.test(l) && !l.trim().startsWith("//"),
    );
    expect(rawLines.length).toBe(sites.length);
    // 6 -> 7 (2026-08-28): the "discord-trend-drop" Worker was registered. The
    // queue and all of its producers had shipped, but nothing consumed it.
    // discord-trend-drop was already owned by housekeeping in ROLE_QUEUES, so
    // no roles.ts change is needed.
    expect(sites.length).toBe(7);
  });

  it("every site resolved a queue name (parse sanity)", () => {
    for (const site of sites) {
      expect(
        site.queueName,
        `worker/index.ts:${site.lineNo} (${site.varName}) — could not find a queue-name string literal near this new Worker( site`,
      ).not.toBeNull();
    }
  });

  it("every site's gate matches the ROLE_QUEUES owner of its queue, and no OTHER role's gate token is present", () => {
    for (const site of sites) {
      const queueName = site.queueName as string;
      const role = QUEUE_OWNER[queueName];
      expect(
        role,
        `worker/index.ts:${site.lineNo} — queue "${queueName}" (${site.varName}) is not owned by any role in ROLE_QUEUES`,
      ).toBeDefined();

      // The publish-post site (index.ts:441) gates on `publishActive`
      // (roles.has("publish") && !PUBLISH_WORKER_DISABLED) rather than a bare
      // roles.has("publish") — both are acceptable proof of the publish gate.
      const expectedToken = `roles.has("${role}")`;
      const hasExpected =
        site.gateExpr.includes(expectedToken) ||
        (role === "publish" && /\bpublishActive\b/.test(site.gateExpr));
      expect(
        hasExpected,
        `worker/index.ts:${site.lineNo} (${site.varName}, queue "${queueName}") must gate on ${expectedToken}` +
          (role === "publish" ? ' (or "publishActive")' : "") +
          ` — got: ${JSON.stringify(site.gateExpr)}`,
      ).toBe(true);

      for (const otherRole of EVERY_ROLE) {
        if (otherRole === role) continue;
        const otherToken = `roles.has("${otherRole}")`;
        expect(
          site.gateExpr.includes(otherToken),
          `worker/index.ts:${site.lineNo} (${site.varName}, queue "${queueName}") is owned by "${role}" but its gate references the WRONG role token ${otherToken} — got: ${JSON.stringify(site.gateExpr)}`,
        ).toBe(false);
      }
    }
  });
});

// ─── 2. cron.schedule( registration sites ────────────────────────────────────

describe("worker/index.ts — cron.schedule( sites are role-gated", () => {
  const cronLineIdxs: number[] = [];
  lines.forEach((l, idx) => {
    if (/cron\.schedule\(/.test(l)) cronLineIdxs.push(idx);
  });

  it("registers exactly 60 cron.schedule( sites — pinned; update ONLY when a cron is deliberately added to or removed from index.ts", () => {
    // 41 -> 42: escrow epic U7 added the "escrow-reconcile" daily cron
    // (worker/index.ts, "0 3 * * *", gated on roles.has("housekeeping")).
    // 42 -> 43: U7 round 2 scope addition added the "escrow-deposit-release"
    // hourly cron ("15 * * * *", same gate) to schedule U2's
    // releaseDueEscrowDeposits().
    // 43 -> 45: U7 round 2 registered U4's two worker ticks (U4 implemented
    // them but left worker/index.ts registration to U7's owned file):
    // "escrow-disburse" ("*/5 * * * *") and "escrow-wise-reconcile"
    // ("*/30 * * * *"), both gated on roles.has("housekeeping").
    // 45 -> 46: Pay stack 3 added the "maturity-settlement-sweep" daily cron
    // ("20 5 * * *", gated on roles.has("housekeeping")) to schedule
    // sweepMaturitySettlements().
    // 46 -> 47: wired the "thumbnail-dead-confirmation" cron
    // ("0 */6 * * *", gated on roles.has("housekeeping")) so
    // scripts/backfill-mirror-thumbnails.ts's callable core actually runs —
    // previously nothing in the repo ever triggered it, so
    // thumbnailDeadConfirmedCount never advanced and no row was ever marked
    // dead.
    // 47 -> 46: the refresh-orchestrator lane split replaced THREE hourly
    // crons that all delegated to the same combined tick (the unified
    // orchestrator plus the legacy inspiration-refresh and auto-refresh-views
    // wrappers) with TWO independent lane crons — one for the stray
    // inspiration rotation, one for the all-user view sync. Net -1. See
    // worker/refresh-orchestrator-tick.ts.
    // +1 for the Outstand reconciliation cron (the safety net for a dropped
    // post.published webhook), registered with the other publish crons.
    // 45 -> 44: that Outstand cron was REMOVED with the provider. The owner
    // cancelled the Outstand subscription on 2026-08-24, the API answers HTTP
    // 402 on every route, and the whole implementation is deleted — so the
    // safety net had nothing left to reconcile.
    // 47 -> 48: the provider-independent view-metrics path added the
    // "social-metrics-refresh" cron ("30 */6 * * *", gated on
    // roles.has("enrich")) for the Instagram + TikTok Apify jobs. Double-gated
    // at runtime and OFF by default (APIFY_SOCIAL_METRICS_ENABLED).
    // 48 -> 44: the ULTRA plan and the Ultra editor POOL were deleted, taking
    // four crons with them — "editor-pool-mint", "editor-pool-stale-sweep",
    // "ultra-late-backlog-sweep" and "ultra-script-drop". The same deletion
    // removed the "va-warmup-reminder" BullMQ Worker (7 -> 6 above), which was
    // hard-gated on plan ULTRA at both enqueue and fire time.
    // 44 -> 42: the entire Apify integration was removed, taking its two
    // scraper crons with it — "facebook-metrics-refresh" ("0 */6 * * *") and
    // "social-metrics-refresh" ("30 */6 * * *"), both gated on
    // roles.has("enrich"). Apify only ever existed as a provider-independent
    // way to read a creator's back catalogue, on the belief that Outstand
    // could not; Outstand's historical import API works, so the reason to
    // exist was gone. The IG/TikTok cron had never run in production (OFF by
    // default behind APIFY_SOCIAL_METRICS_ENABLED); the Facebook one had, so
    // Facebook view metrics now come from the Post for Me feed sync alone.
    // 42 -> 43: the editor deadline sweep added the "edit-deadline-sweep" cron
    // ("*/10 * * * *", gated on roles.has("housekeeping")) to run
    // runEditDeadlineSweep() — the tick that bounds the previously unbounded
    // editor hold by raising an EditorEscalation. It changes no phase, status
    // or video pointer, so it is not a publish gate.
    // 43 -> 44: the Groq model-availability check added the "groq-model-check"
    // cron ("20 7 * * *", gated on roles.has("housekeeping")). Groq retired
    // llama-3.3-70b-versatile under us and help chat was hard-down in
    // production with no alert; this asks Groq once a day which models the
    // account is actually served and files a CRITICAL PROVIDER_MODEL_UNAVAILABLE
    // alert for any model string the code pins that has gone missing. Read-only
    // and fail-open — an indeterminate answer does nothing.
    // 44 -> 45: Discord member provisioning added the
    // "discord-member-provision" cron ("*/10 * * * *", gated on
    // roles.has("housekeeping")). It creates the private support + editing
    // channel pair for new guild members, reconciles the creator/editor role
    // (grants AND revokes), and stamps departures. Fail-closed on unset env.
    // 45 -> 44: the Outstand reconciliation cron was REMOVED with the
    // provider. The owner cancelled the Outstand subscription on 2026-08-24,
    // the API answers HTTP 402 on every route, and the whole implementation
    // is deleted — so the safety net had nothing left to reconcile.
    // 44 -> 51 (2026-08-26, the V2 catch-up merge). This branch's crons are the
    // UNION of both sides. Production's 44 gain V2's SEVEN that the merge had
    // dropped or that production never had:
    //   "editor-pool-stale-sweep"      (*/5)     org-side editor marketplace
    //   "edit-request-timeout-sweep"   (*/5)     Q14 auto-refund on timeout
    //   "edit-request-ingredient-sweep"(*/5)     orphan ingredient cleanup
    //   "editor-release-alerts"        (*/5)     release-rate reconciler
    //   "discord-health"               (15 */6)
    //   "discord-trending-drops"       (0 15)
    //   "discord-trend-drop-resume"    (*/5)
    //
    // ⛔ "facebook-metrics-refresh" is deliberately NOT among them: production
    // removed the whole Apify integration (see the 44 -> 42 entry above) and
    // that decision stands — Facebook view metrics come from the Post for Me
    // feed sync now. Its handler is not restored either.
    //
    // ⚠️ "editor-pool-stale-sweep" IS restored even though the 48 -> 44 entry
    // above removed it with the Ultra pool. Its handler rides the ORG-SIDE
    // EditTask marketplace, which the owner ruled must live; only the Ripple-
    // operated mint sibling was Ultra's.
    //
    // 51 -> 50 (2026-08-26, the in-app warmup deletion). NOT a warmup cron:
    // all three of those went in the 2026-08-08 deletion long before this
    // branch. What went here is a DUPLICATE "discord-member-provision" cron.
    // The catch-up merge had pasted a second, byte-for-byte equivalent copy
    // (same lock name, same 9-minute TTL, same sweep call, differing only in
    // whitespace and one log separator) into the slot the deleted
    // "va-warmup-queue" cron vacated, leaving the warmup section header on top
    // of it — which is why worker/__tests__/cron-nesting.test.ts recorded it as
    // a "retry sibling". It never was one. Both copies took the same lock, so
    // the sweep did not double-run; the cost was a redundant registration and
    // a lock contention every ten minutes. The canonical copy remains.
    //
    // 50 -> 51 (2026-08-31, clip retention). "clip-retention-sweep"
    // ("0 * * * *", role `housekeeping`) deletes a posted video's S3 object
    // once EVERY post using it is genuinely published past the grace period,
    // on both the normal (publishHandoff NULL) and boosted (SHEET_PUBLISHED)
    // rails. Owner: *"video clips should not stay in S3 forever after posting"*.
    //
    // 51 -> 52 (2026-09-02, boosted YouTube view counts). "boosted-youtube-refresh"
    // ("30 */6 * * *", role `enrich`) reads PUBLIC YouTube channel data for
    // admin-set boosted handles, which is the only boosted platform we can
    // serve without the partner analytics API. It scans a channel to MATCH,
    // never to CLAIM: a view count only lands on a post Ripple actually handed
    // off. Owner: *"also use the YouTube API for boosted posts"*.
    // Facebook adds one enrich-only resumable history/metrics tick.
    // Instagram and TikTok each add one enrich-only resumable feed tick.
    // Runtime headroom samples both configured worker services.
    // +1: default-off, publish-role Swello authorized-intent recovery.
    // +1: bounded default-off Swello terminal status observer.
    // +1: bounded publish-role retry for credit-blocked Drive posts.
    // 60 -> 61: swello-receipt-reconciliation (B4, 2026-10-16).
    // 61 -> 50 (SPEC CHANGE, owner 2026-10-21: "turn off boosted posting across
    // the board for everyone, swello is disconinuiign services"): the five
    // Swello crons, boosted-campaign-charges, partner-analytics-refresh and the
    // four boosted-{youtube,instagram,tiktok,facebook}-refresh crons are gone.
    // 50 -> 51 (owner 2026-10-22): the hourly housekeeping daily-target-reminders sweep.
    // 51 -> 50 (owner 2026-10-23): credit-cycle-rollover unregistered (plans grant no credits).
    // 51 -> 52 (owner 2026-11-04): "member-video-warm" ("*/15 * * * *", gated on
    // roles.has("scrape"), the role that hosts the warm mirror pool).
    // 52 -> 53 (owner 2026-11-07): "weekly-goal-milestone-pings" ("*/5 * * * *", gated on
    // roles.has("housekeeping")) pings the student at a goal's start, halfway and the day before.
    // +2: daily Discord coaching leaderboard and its same-day catch-up.
    expect(cronLineIdxs.length).toBe(55);
  });

  it("does not register the retired Outstand reconcile cron", () => {
    expect(src).not.toMatch(/reconcileOutstandPosts/);
    expect(src).not.toMatch(/outstand-reconcile/);
    expect(src).not.toMatch(/providers\/outstand/);
  });

  it("every cron.schedule( site is role-gated — either inline on the same line (`if (roles.has(\"role\")) cron.schedule(`) or wrapped by an `if (publishActive) {` / `if (roles.has(\"role\")) {` block opener within the preceding 15 lines", () => {
    const LOOKBACK = 15;
    const blockOpenerRe = /^if\s*\(\s*(roles\.has\("[a-z]+"\)|publishActive)\s*\)\s*\{$/;
    for (const idx of cronLineIdxs) {
      const line = lines[idx];
      let gated = /roles\.has\(|publishActive/.test(line);
      if (!gated) {
        for (let back = 1; back <= LOOKBACK && idx - back >= 0; back++) {
          const prev = lines[idx - back].trim();
          if (blockOpenerRe.test(prev)) {
            gated = true;
            break;
          }
          // A bare closing brace this close above means we've already walked
          // past the enclosing scope without finding a gate — stop looking.
          if (prev === "}") break;
        }
      }
      expect(
        gated,
        `worker/index.ts:${idx + 1} — cron.schedule( site has no roles.has(...)/publishActive gate on its own line or within ${LOOKBACK} preceding lines`,
      ).toBe(true);
    }
  });
});

// ─── 2b. thumbnail-dead-confirmation cron — registered under housekeeping,  ──
//         and under housekeeping ONLY ────────────────────────────────────────
//
// The generic check above only proves SOME role gates each cron.schedule(
// site — not that it's the CORRECT role. This is the class of gap Unit 1's
// brief called out by name ("a job assigned to a role no service owns
// silently never runs"), so this cron gets its own dedicated, name-anchored
// assertion rather than relying on the generic scan alone.
describe("worker/index.ts — thumbnail-dead-confirmation cron is gated on housekeeping, and ONLY housekeeping", () => {
  // Anchored on the cron-lock NAME (unique, stable) rather than a line
  // number so this survives unrelated reordering elsewhere in the file.
  const nameRe = /safeWithCronLock\("thumbnail-dead-confirmation"/;

  it("the cron-lock name appears exactly once in worker/index.ts", () => {
    const matches = src.match(new RegExp(nameRe.source, "g")) ?? [];
    expect(matches.length).toBe(1);
  });

  it("its registration line and the immediately preceding `if (roles.has(...))` are gated on housekeeping — and no other role token appears in either", () => {
    const lockLineIdx = lines.findIndex((l) => nameRe.test(l));
    expect(lockLineIdx, "could not find the thumbnail-dead-confirmation cron-lock line").toBeGreaterThanOrEqual(0);

    // Walk upward to the `cron.schedule(` site that owns this lock call,
    // then confirm ITS line carries the housekeeping gate (inline, per this
    // cron's actual registration style: `if (roles.has("housekeeping")) cron.schedule(...)`).
    let scheduleLineIdx = -1;
    for (let i = lockLineIdx; i >= Math.max(0, lockLineIdx - 10); i--) {
      if (/cron\.schedule\(/.test(lines[i])) {
        scheduleLineIdx = i;
        break;
      }
    }
    expect(scheduleLineIdx, "could not find the owning cron.schedule( site above the lock call").toBeGreaterThanOrEqual(0);

    const scheduleLine = lines[scheduleLineIdx];
    expect(scheduleLine).toContain('roles.has("housekeeping")');

    for (const otherRole of EVERY_ROLE) {
      if (otherRole === "housekeeping") continue;
      expect(
        scheduleLine.includes(`roles.has("${otherRole}")`),
        `thumbnail-dead-confirmation's cron.schedule( line references the WRONG role token roles.has("${otherRole}") — got: ${JSON.stringify(scheduleLine)}`,
      ).toBe(false);
    }
  });

  it("the registration-confirmation console.log line is also gated on housekeeping only", () => {
    const logLineIdx = lines.findIndex((l) =>
      l.includes('console.log("[thumbnail-dead-confirmation] cron registered'),
    );
    expect(logLineIdx).toBeGreaterThanOrEqual(0);
    expect(lines[logLineIdx]).toContain('roles.has("housekeeping")');
    for (const otherRole of EVERY_ROLE) {
      if (otherRole === "housekeeping") continue;
      expect(lines[logLineIdx].includes(`roles.has("${otherRole}")`)).toBe(false);
    }
  });
});

// ─── 3. role-gated require() sites ───────────────────────────────────────────

describe("worker/index.ts — role-gated require() sites match ROLE_QUEUES", () => {
  // Pinned module path -> gating role. Update this ONLY alongside a
  // deliberate reassignment of that module's role in index.ts (and keep it
  // consistent with REQUIRE_MODULE_QUEUES / ROLE_QUEUES below).
  const REQUIRE_ROLE: Record<string, WorkerRole> = {
    "./example-video": "enrich",
    "./trend-ingest": "enrich",
    "./trend-enrich": "enrich",
    "./popular-creator-enrich": "enrich",
    "./popular-creator-daily-sync": "enrich",
    "./popular-creator-metric-refresh": "enrich",
    "./format-discover": "enrich",
    "./scrape": "scrape",
    "./video-mirror": "scrape",
    "./video-import": "scrape",
    "./inspiration-ask": "enrich",
    "./public-handle-first-scrape": "enrich",
    "./media-url-backfill": "housekeeping",
    "./email-outbox": "housekeeping",
    // Lesson-video transcode (2026-08-02). Housekeeping, NOT scrape — see the
    // ROLE_QUEUES comment in lib/worker/roles.ts.
    "./lesson-transcode": "housekeeping",
    // Cover-picker filmstrip (2026-09-01). Housekeeping because ffmpeg already
    // runs on that service; NOT scrape, whose user-facing mirror pool it would
    // compete with. See worker/filmstrip.ts.
    "./filmstrip": "housekeeping",
    "./cover-still": "housekeeping",
  };

  // Which queue(s) each required module registers (per the ROLE_QUEUES doc
  // comments in lib/worker/roles.ts) — used to cross-check REQUIRE_ROLE
  // against ROLE_QUEUES ownership rather than trusting REQUIRE_ROLE in
  // isolation. Update alongside a module that starts/stops registering a
  // queue.
  const REQUIRE_MODULE_QUEUES: Record<string, readonly string[]> = {
    "./example-video": ["fetch-example-video"],
    "./trend-ingest": ["trend-ingest"],
    "./trend-enrich": ["trend-enrich"],
    "./popular-creator-enrich": ["popular-creator-enrich"],
    "./popular-creator-daily-sync": ["popular-creator-daily-sync"],
    "./popular-creator-metric-refresh": ["popular-creator-metric-refresh"],
    "./format-discover": ["format-discover"],
    "./scrape": ["scrape-creator", "transcribe-video"],
    "./video-mirror": ["inspiration-video-mirror"],
    "./video-import": ["video-import"],
    "./inspiration-ask": ["inspiration-ask"],
    "./public-handle-first-scrape": ["public-handle-first-scrape"],
    "./media-url-backfill": ["media-url-backfill"],
    "./email-outbox": ["email-outbox"],
    "./lesson-transcode": ["lesson-transcode"],
    "./filmstrip": ["video-filmstrip"],
    "./cover-still": ["cover-still"],
  };

  const requireRe =
    /if\s*\(\s*roles\.has\("([a-z]+)"\)\s*\)\s*require\("([^"]+)"\)/g;
  const found: Array<{ role: string; modPath: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = requireRe.exec(src))) {
    found.push({ role: m[1], modPath: m[2] });
  }

  // 15 -> 16 (2026-11-05): "./public-handle-first-scrape" on enrich.
  // 16 -> 17 (2026-11-15): "./video-import" on scrape.
  it("finds exactly 17 role-gated require() sites — pinned; update ONLY when a role-gated module is added to/removed from index.ts", () => {
    expect(found.length).toBe(17);
    expect(found.map((f) => f.modPath).sort()).toEqual(
      Object.keys(REQUIRE_ROLE).sort(),
    );
  });

  it("every require() site's role in index.ts matches the pinned REQUIRE_ROLE map (catches a reassigned gate)", () => {
    for (const { role, modPath } of found) {
      expect(
        REQUIRE_ROLE[modPath],
        `require("${modPath}") appears in index.ts but has no entry in REQUIRE_ROLE — add it`,
      ).toBeDefined();
      expect(
        role,
        `require("${modPath}") is gated by role "${role}" in index.ts but REQUIRE_ROLE pins "${REQUIRE_ROLE[modPath]}"`,
      ).toBe(REQUIRE_ROLE[modPath]);
    }
  });

  it("REQUIRE_ROLE stays consistent with ROLE_QUEUES for every module that registers a queue", () => {
    for (const [modPath, queues] of Object.entries(REQUIRE_MODULE_QUEUES)) {
      for (const q of queues) {
        const owner = QUEUE_OWNER[q];
        expect(
          owner,
          `queue "${q}" (registered by ${modPath}) is not owned by any role in ROLE_QUEUES`,
        ).toBeDefined();
        expect(
          REQUIRE_ROLE[modPath],
          `REQUIRE_ROLE["${modPath}"] = "${REQUIRE_ROLE[modPath]}" must match ROLE_QUEUES owner "${owner}" of queue "${q}"`,
        ).toBe(owner);
      }
    }
  });
});

// ─── 4. writeWorkerStarted() stays unconditional ─────────────────────────────

describe("worker/index.ts — writeWorkerStarted() stays unconditional", () => {
  it("the call site exists exactly once and is NOT gated by roles.has(...) within its statement", () => {
    // Exclude the named import line (`import { ..., writeWorkerStarted, ... }
    // from "@/lib/worker-heartbeat";`), which never has a trailing `(`.
    const callLines = lines
      .map((l, idx) => ({ l, idx }))
      .filter(({ l }) => /writeWorkerStarted\(\)/.test(l));

    expect(
      callLines.length,
      "writeWorkerStarted() call site not found (or found more than once) in worker/index.ts",
    ).toBe(1);

    const { l: line, idx } = callLines[0];
    expect(
      line.trim().startsWith("if"),
      `worker/index.ts:${idx + 1} — writeWorkerStarted() must not be gated behind an if(...) on its own statement line: ${JSON.stringify(line)}`,
    ).toBe(false);
    expect(
      line,
      `worker/index.ts:${idx + 1} — writeWorkerStarted() statement must not reference roles.has(...): ${JSON.stringify(line)}`,
    ).not.toMatch(/roles\.has\(/);
  });
});
