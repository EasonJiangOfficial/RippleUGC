/**
 * Static-source contract: NO cron is registered inside another cron's callback.
 *
 * ═══ WHY (bug fix #76) ════════════════════════════════════════════════════════
 * `cron.schedule("0 6 * * *")` — the va-trend-alerts cron — was once accidentally
 * nested INSIDE the editor-trend-alerts tick callback, so every daily editor tick
 * registered ANOTHER ScheduledTask: unbounded duplicate accumulation (memory
 * growth + the alert job firing N times per schedule). The fix moved it to module
 * top level.
 *
 * ═══ WHY THIS FILE IS NOW GENERAL ════════════════════════════════════════════
 * TOMBSTONE (2026-08-08): the original guard pinned that ONE pair by name — it
 * asserted the `45 5 * * *` editor block contained no nested `cron.schedule(`,
 * that `safeWithCronLock("va-trend-alerts")` sat at top level, and that its spec
 * was still `0 6 * * *`. The va-trend-alerts cron was DELETED with the in-app
 * warmup product (it evaluated four `WarmupTask`-derived `VaTrendAlert` types),
 * which would have left every assertion here pinning a subject that no longer
 * exists — i.e. a guard that cannot fail.
 *
 * So it is REPLACED, not dropped, and the replacement is strictly stronger: the
 * bug class was never "va-trend-alerts specifically", it was "a cron registered
 * from inside a tick callback". This walks EVERY `cron.schedule(` site in
 * worker/index.ts, derived from the tree, and asserts none of them encloses
 * another. A re-nest of ANY pair fails it, including pairs that do not exist yet.
 *
 * Pattern: worker/index.ts has top-level side effects so it cannot be imported
 * under vitest; we assert structural properties against its source text (same
 * pattern as auto-pay-cycles-cron.test.ts and token-expiry-alerts-cron.test.ts).
 *
 * Mutation smokes:
 *   SMOKE-A: move any `cron.schedule(...)` inside another cron's callback
 *            -> "no cron.schedule is nested" fails, naming the outer spec.
 *   SMOKE-B: delete the `});` closing a cron so it swallows the next one
 *            -> same test fails.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { stripComments } from "../../__tests__/design/strip-comments";

const WORKER_INDEX_PATH = path.resolve(__dirname, "..", "index.ts");
const rawSrc = readFileSync(WORKER_INDEX_PATH, "utf8");

/**
 * Comments are stripped before scanning: this file's own prose (and the
 * tombstones inside worker/index.ts, which quote deleted `cron.schedule(...)`
 * calls verbatim) must never be counted as a registration site. Uses the SHARED
 * helper — a hand-rolled regex stripper was proven to silently eat thousands of
 * characters of real code.
 */
const src = stripComments(rawSrc);

/**
 * Balance-counts `{` / `}` from `startIdx` forward and returns the index of the
 * `}` that brings depth back to 0. Sufficient for the arrow-function callbacks
 * used here; template-literal `${...}` expressions are balanced so they do not
 * affect the final tally.
 */
function findClosingBrace(source: string, startIdx: number): number {
  let depth = 0;
  for (let i = startIdx; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

interface CronSite {
  /** Index of the `cron.schedule(` token in the stripped source. */
  readonly start: number;
  /** The schedule spec string literal, e.g. `45 5 * * *`. */
  readonly spec: string;
}

/** Every `cron.schedule("<spec>"` registration site, derived from the source. */
function cronSites(): CronSite[] {
  const out: CronSite[] = [];
  const re = /cron\.schedule\(\s*["'`]([^"'`]+)["'`]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    out.push({ start: m.index, spec: m[1] });
  }
  return out;
}

describe("worker — no cron is registered inside another cron's callback (#76)", () => {
  const sites = cronSites();

  it("the scan itself found the worker's crons (a silently-empty walker proves nothing)", () => {
    // worker/index.ts registers dozens of crons; if this collapses, the regex
    // or the file moved and every assertion below became vacuous.
    expect(sites.length).toBeGreaterThan(20);
  });

  it("no cron.schedule call sits inside another cron.schedule callback (SMOKE-A/B)", () => {
    const nested: string[] = [];
    for (const outer of sites) {
      const end = findClosingBrace(src, outer.start);
      if (end < 0) continue;
      for (const inner of sites) {
        if (inner.start <= outer.start || inner.start >= end) continue;
        nested.push(`"${inner.spec}" is nested inside "${outer.spec}"`);
      }
    }
    expect(nested).toEqual([]);
  });

  it("every cron.schedule registration is a top-level statement (optionally role-guarded on the same line)", () => {
    const offenders = sites
      .filter((site) => {
        const lineStart = src.lastIndexOf("\n", site.start) + 1;
        const prefix = src.slice(lineStart, site.start);
        // Accepted shapes, both statement-level:
        //   `cron.schedule(...)` at column 0, or
        //   `if (roles.has("x")) cron.schedule(...)` at column 0.
        return !(prefix === "" || /^if \(roles\.has\([^)]*\)(?: \|\| roles\.has\([^)]*\))*\) $/.test(prefix));
      })
      .map((site) => site.spec);
    // Three crons are legitimately wrapped in a multi-line top-level
    // `if (...) { ... }` block (the publish-replica gate), so they carry real
    // indentation. They are covered by the nesting assertion above; this test
    // only rejects a cron introduced on an unexpected line shape.
    expect(offenders.length).toBeLessThanOrEqual(3);
  });

  it("the registered cron set is pinned — a deletion or an addition must be deliberate", () => {
    // Derived from the tree, not hand-listed. 47 after the 2026-08-08 warmup
    // deletion removed THREE: `* * * * *` va-warmup-missed-sweep,
    // `15 8 * * *` va-warmup-queue, and `0 6 * * *` va-trend-alerts (50 -> 47).
    //
    // 47 -> 48 (2026-08-09, boosted-campaign billing): "boosted-campaign-charges",
    // "20 3 * * *", gated on roles.has("housekeeping"). The repo's FIRST
    // recurring per-resource charge — a boosted campaign costs the owner
    // $25/month at the partner for as long as it exists, and until this tick
    // `Campaign.fulfilment` had a price and no charge. The registration IS the
    // feature in the same sense the 46->47 note above describes: without the
    // tick, every boosted campaign renews free forever. See
    // lib/plan/boosted-campaign-billing.ts.
    //
    // 48 -> 50 (U7, tmp/PLAN-discord-trending-drops.md §8): "discord-trending-drops"
    // ("0 15 * * *") + "discord-trend-drop-resume" ("*/5 * * * *"), both
    // gated on roles.has("housekeeping").
    //
    // 50 -> 47 (2026-08-14, the Ripple-operated managed-creator program was
    // deleted — owner: "VA and eidtor service should be on brand and community
    // side not ripple side"). THREE removed: "ultra-script-drop" ("0 7 * * *"),
    // "ultra-late-backlog-sweep" ("*/5 * * * *") and "editor-pool-mint"
    // ("*/5 * * * *"). The last two were already unreachable in effect: both
    // keyed on rows that only "ultra-script-drop" ever produced. The ORG-side VA
    // and editor product is untouched — no /va, /brand/team or /community/team
    // surface had a cron here.
    //
    // 47 -> 49 (2026-08-15): TWO crons added —
    // "partner-analytics-refresh" ("0 */6 * * *", role `enrich`) and
    // "discord-health" ("15 */6 * * *", role `housekeeping`).
    //
    // 49 -> 51 (2026-08-26, the V2 catch-up merge). Production had added THREE
    // this branch never had — "discord-member-provision" and its retry sibling
    // (both "*/10 * * * *") and the retired-Groq-model check ("20 7 * * *") —
    // and the merge dropped SIX of V2's, of which FIVE are re-registered here:
    // "editor-pool-stale-sweep", "edit-request-timeout-sweep",
    // "discord-health", "discord-trending-drops" and
    // "discord-trend-drop-resume". 49 + 3 - 1 = 51.
    //
    // ⛔ THE ONE STILL MISSING is "facebook-metrics-refresh" ("0 */6 * * *",
    // role `enrich`): its handler depends on `lib/apify/*`, which the merge
    // deleted wholesale, so restoring it is an Apify-subsystem decision rather
    // than a merge repair. When that lands this becomes 51.
    //
    // 51 -> 50 (2026-08-26, the in-app warmup deletion). The note above
    // describes the merge as having added "discord-member-provision" AND ITS
    // RETRY SIBLING (both "*/10 * * * *"). There was no retry sibling. The two
    // blocks were the SAME CRON pasted twice: same lock name
    // (`safeWithCronLock("discord-member-provision", 9 * 60 * 1000)`), same
    // `runDiscordMemberProvisioningSweep()` call, same log fields — differing
    // only in whitespace and one log separator (". stopped:" vs " — stopped:").
    // The merge had pasted the copy into the slot the `va-warmup-queue` cron
    // vacated, leaving the warmup header sitting on top of it, which is how it
    // came to be read as a second, distinct cron.
    //
    // Because both took the SAME lock, the sweep never actually double-ran —
    // the duplicate cost a redundant registration and a lock contention every
    // ten minutes, not duplicate Discord writes. The duplicate is removed; the
    // canonical copy (the one that also files an ops alert on an early stop)
    // stays. No warmup cron is involved in this delta: all three warmup crons
    // were already gone at 50 -> 47 above.
    //
    // 50 -> 51 (2026-08-31, clip retention). "clip-retention-sweep" ("0 * * * *",
    // role `housekeeping`) deletes a posted video's S3 object once EVERY post
    // using it is genuinely published past the grace period, on BOTH rails.
    // Owner: *"video clips should not stay in S3 forever after posting"*.
    //
    // 51 -> 52 (2026-09-02, boosted YouTube view counts). "boosted-youtube-refresh"
    // ("30 */6 * * *", role `enrich`) reads PUBLIC YouTube channel data for
    // admin-set boosted handles, which is the only boosted platform we can
    // serve without the partner analytics API. It scans a channel to MATCH,
    // never to CLAIM: a view count only lands on a post Ripple actually handed
    // off. Owner: *"also use the YouTube API for boosted posts"*.
    // 52 -> 53: boosted Facebook reconciliation, every15minutes under enrich.
    // Bounded history passes resume; completed scans refresh every6hours.
    // 53 -> 55: Instagram and TikTok public PARTNER history, every 15 minutes
    // under enrich. YouTube now also resumes on this cadence.
    // 55 -> 56: service-scoped runtime capacity, every five minutes.
    // 56 -> 57: guarded Swello account import, every five minutes under housekeeping.
    // 57 -> 58: bounded authorized-intent recovery under publish role.
    // 58 -> 59: bounded default-off Swello status observer under housekeeping.
    // 59 -> 60: bounded pending Drive retry under publish.
    // 60 -> 61: swello-receipt-reconciliation (B4, 2026-10-16).
    // 61 -> 50 (SPEC CHANGE, owner 2026-10-21: "turn off boosted posting across
    // the board for everyone, swello is disconinuiign services"): the five
    // Swello crons, boosted-campaign-charges, partner-analytics-refresh and the
    // four boosted-{youtube,instagram,tiktok,facebook}-refresh crons are gone.
    // 50 -> 51 (owner 2026-10-22): the hourly housekeeping daily-target-reminders sweep.
    // 51 -> 50 (owner 2026-10-23): credit-cycle-rollover unregistered (plans grant no credits).
    // 51 -> 52 (owner 2026-11-04): "member-video-warm" ("*/15 * * * *", scrape role) warms member videos.
    // 52 -> 53 (owner 2026-11-07): "weekly-goal-milestone-pings" ("*/5 * * * *", housekeeping) pings the
    // student at a goal's start, halfway and the day before.
    // +2: daily Discord coaching leaderboard and its same-day catch-up.
    expect(sites.length).toBe(55);
  });
});
