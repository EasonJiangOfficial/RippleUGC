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
    // 7 -> 6 (2026-08-08): the `va-warmup-reminder` Worker was deleted with the
    // in-app warmup product, along with its queue in lib/queue.ts and its entry
    // in ROLE_QUEUES.publish.
    // 6 -> 7 (U7, tmp/PLAN-discord-trending-drops.md): added the
    // "discord-trend-drop" Worker (housekeeping), ROLE_QUEUES.housekeeping.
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

  it("registers exactly 46 cron.schedule( sites — pinned; update ONLY when a cron is deliberately added to or removed from index.ts", () => {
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
    // 46 -> 47: the V2 editing marketplace added the "edit-request-timeout-sweep"
    // cron ("*/5 * * * *", gated on roles.has("housekeeping")) to run
    // sweepEditRequestTimeouts() — owner spec Q14's two timers (24h to claim,
    // 72h to deliver). It is REGISTERED here rather than left as a callable core
    // precisely because of the 46->47 lesson above: a sweep nothing triggers is
    // dead code, and this one is what CANCELS AND REFUNDS a creator's 4 credits
    // when no editor picks the job up, so leaving it unwired would silently keep
    // creators charged for work that never happens.
    //
    // 47 -> 48 (Ripple V2, Hyper Credits): "credit-cycle-rollover", 03:00 UTC
    // daily. THE SAME LESSON AGAIN, and the most expensive instance of it yet:
    // `lib/credits/cycle.ts` shipped as a complete, fully tested grant/expire
    // engine with ZERO call sites while the CHARGE path was already live — so
    // every credit-metered creator would have sat at a 0 balance and been
    // refused INSUFFICIENT_CREDITS on their first schedule. `runCreditCycle`
    // (lib/credits/cycle-driver.ts) is the caller, and this count is what stops
    // it from being silently unregistered again.
    //
    // 48 -> 49 (Ripple V2, Discord): "discord-member-provision", */10 * * * *,
    // gated on roles.has("housekeeping"). Owner ask: when someone joins the
    // Ripple Discord the bot should auto-create their private support +
    // editing channels. Discord has NO outbound webhook for a member join, and
    // the only push path (the GUILD_MEMBER_ADD gateway event) needs a
    // persistent WebSocket — which cannot live on Vercel, would need a new
    // dependency here, would be duplicated across worker replicas, and loses
    // events across a deploy. So the delivery mechanism IS this cron: a REST
    // reconciliation sweep that is idempotent by construction and self-heals.
    // That makes the registration load-bearing in the 46->47 sense — the whole
    // feature is the tick. See worker/discord-member-provision.ts.
    //
    // 49 -> 50 (Ripple V2, editor marketplace): "editor-job-digest",
    // "0 */4 * * *", gated on roles.has("housekeeping"). Owner ask: "also make
    // sure editors get email notifications too." The per-request in-app fan-out
    // deliberately sends NO email (one message per editor per request is how an
    // editor gets forty a day and the sending domain gets a spam complaint), so
    // the email half only exists as this batched window — which makes the
    // registration the whole feature in the 46->47 sense again. See
    // worker/editor-job-digest.ts.
    //
    // (2026-08-14, same site REPURPOSED, count unchanged): the owner's later,
    // more specific ask — "an email for every job", "make it opt out" —
    // overrides the batching decision above. The SAME cron.schedule site now
    // registers "editor-job-notify" ("*/5 * * * *") instead of the 4-hourly
    // digest: one cron.schedule removed, one added, net 50. See
    // worker/editor-job-notify.ts.
    //
    // 50 -> 47 (2026-08-08, in-app warmup DELETED): THREE crons removed in one
    // change — "va-warmup-missed-sweep" ("* * * * *", role `warmup`),
    // "va-warmup-queue" ("15 8 * * *", role `warmup`) and "va-trend-alerts"
    // ("0 6 * * *", role `housekeeping`). The first two were the ONLY crons the
    // `warmup` role gated; the third evaluated four `WarmupTask`-derived
    // VaTrendAlert types. This is the 46->47 lesson RUNNING IN REVERSE and it is
    // deliberate: the features are gone, so the ticks must go with them. See the
    // tombstones at those three sites in worker/index.ts and in
    // lib/posts/warmup-gate.ts.
    //
    // 47 -> 48 (2026-08-09, boosted-campaign billing): ONE cron added —
    // "boosted-campaign-charges" ("20 3 * * *", role `housekeeping`), the
    // repo's first RECURRING per-resource charge. A boosted campaign costs the
    // owner $25/month at the partner for as long as it exists; before this tick
    // `Campaign.fulfilment` had a price, an entitlement table and an admin cost
    // roll-up and NOTHING that charged it. This is the 46->47 lesson again in
    // its original direction: the registration is the whole feature, because
    // without it every boosted campaign renews free forever. See
    // lib/plan/boosted-campaign-billing.ts and its GRANT-FIRST invariant for
    // why the 03:20 slot (after the 03:00 grant) is belt rather than braces.
    //
    // 48 -> 50 (U7, tmp/PLAN-discord-trending-drops.md §8): TWO crons added —
    // "discord-trending-drops" ("0 15 * * *", the scheduled sweep) and
    // "discord-trend-drop-resume" ("*/5 * * * *", the self-healing resume
    // sweep), both role `housekeeping`.
    //
    // 50 -> 47 (2026-08-14): the Ripple-operated managed-creator program was
    // deleted, taking THREE `housekeeping` crons with it — "ultra-script-drop",
    // "ultra-late-backlog-sweep" and "editor-pool-mint". See the same note in
    // worker/__tests__/cron-nesting.test.ts.
    //
    // 47 -> 48 (2026-08-15, Discord leftovers): "discord-health",
    // "15 */6 * * *", gated on roles.has("housekeeping"). runDiscordHealthChecks
    // had exactly one caller (an admin click). The registration is the whole
    // feature in the 46->47 sense: without this tick nothing alerts.
    expect(cronLineIdxs.length).toBe(48);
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
    "./inspiration-ask": "enrich",
    "./media-url-backfill": "housekeeping",
    "./email-outbox": "housekeeping",
    // Lesson-video transcode (2026-08-02). Housekeeping, NOT scrape — see the
    // ROLE_QUEUES comment in lib/worker/roles.ts.
    "./lesson-transcode": "housekeeping",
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
    "./inspiration-ask": ["inspiration-ask"],
    "./media-url-backfill": ["media-url-backfill"],
    "./email-outbox": ["email-outbox"],
    "./lesson-transcode": ["lesson-transcode"],
  };

  const requireRe =
    /if\s*\(\s*roles\.has\("([a-z]+)"\)\s*\)\s*require\("([^"]+)"\)/g;
  const found: Array<{ role: string; modPath: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = requireRe.exec(src))) {
    found.push({ role: m[1], modPath: m[2] });
  }

  it("finds exactly 13 role-gated require() sites — pinned; update ONLY when a role-gated module is added to/removed from index.ts", () => {
    expect(found.length).toBe(13);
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
