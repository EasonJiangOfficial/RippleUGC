/**
 * THE IN-APP WARMUP PRODUCT MUST NOT COME BACK.
 *
 * ═══ WHY THIS GUARD EXISTS ═════════════════════════════════════════════════
 * Owner directive 2026-08-08, verbatim: "by autowarmup now I mean my partner
 * warming up with his phone farm, not the old autowarmup feature, that should
 * be eliminated for good".
 *
 * RippleUGC shipped an in-app warmup product in three layers, and the first two
 * had ALREADY been removed once and left behind live scaffolding that quietly
 * kept the feature reachable:
 *
 *   1. an automated Patchright browser BOT (likes / follows / comments /
 *      scrolls around each publish). Its ENGINE was deleted 2026-07-12 — but
 *      the `WARMUP_FEATURE_ENABLED` flag, the `isWarmupEligibleAccount` /
 *      `shouldScheduleWarmupAtCreation` gates, the `warmup-session` BullMQ
 *      queue, `ConnectedAccount.autoWarmup` and `ScheduledPost.warmupScheduled`
 *      all SURVIVED that cleanup, explicitly so "a revert has somewhere to
 *      write" (lib/feature-flags.ts, pre-deletion);
 *   2. a HUMAN VA warmup queue: `WarmupTask` (one row per connected account per
 *      UTC day, worked off `/va/warmup`) and `VaWarmupTask` (PRE `[T−10, T]` +
 *      POST `[T, T+5]` blocks per managed post, worked off the `/va/today`
 *      runsheet and a subscribable iCal feed), with a MISSED sweep cron, a
 *      daily generator cron, claim/complete routes, reassignment transfers,
 *      QA and BullMQ reminders;
 *   3. a PAID ADD-ON: `WarmupEntitlement`, its own Stripe subscription
 *      (`STRIPE_WARMUP_PRICE_ID`), a checkout route and webhook activate /
 *      deactivate handlers.
 *
 * All three were deleted 2026-08-08 with ZERO production rows in
 * `WarmupTask` / `VaWarmupTask` / `WarmupEntitlement` and ZERO active paid
 * add-ons (verified read-only that day). "Warmup" now means the PARTNER'S
 * PHONE FARM: external, off-platform fulfilment with no code in this repo,
 * billed with the post as ONE action on the premium credit rail.
 *
 * ═══ WHAT THIS ASSERTS, AND WHY IT IS TREE-DERIVED ═════════════════════════
 * The previous cleanup left a flag and a set of gates behind and the feature
 * stayed one env var from returning. A point-fix guard on those specific files
 * would not have caught the SECOND layer. So this walks the source tree and
 * asserts three classes of subject are absent everywhere:
 *
 *   A. the Prisma models + enum (schema-level — the storage the product needs);
 *   B. the runtime symbols (the flag, the gates, the queues, the crons);
 *   C. the routes and pages (the surfaces).
 *
 * ═══ COMMENTS ARE STRIPPED, WITH THE SHARED HELPER ═════════════════════════
 * This deletion left DELIBERATE TOMBSTONES that NAME every deleted symbol —
 * that is the point of them ("deleting the history is how someone rebuilds
 * it"). Matching raw text would punish exactly the documentation that keeps
 * the decision from being reversed, so comments are removed first using
 * `__tests__/design/strip-comments.ts`. A hand-rolled stripper is NOT
 * acceptable here: a sibling lane proved a naive `/\*[\s\S]*?\*\/` regex
 * silently eats ~4,000 characters of real code the moment a `//` comment
 * contains the characters that open a block comment — which would make this
 * guard pass by blindness.
 *
 * ⚠️ IF YOU ARE HERE BECAUSE THIS TEST IS RED: you have added something back.
 * Read the full tombstone in `lib/posts/warmup-gate.ts` first. If the owner has
 * genuinely re-commissioned an in-app warmup feature, DELETE this file in the
 * same commit with a note saying who asked and when — do not weaken it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import { stripComments } from "./strip-comments";

const REPO_ROOT = process.cwd();
const CODE_ROOTS = ["app", "components", "lib", "worker"];
const EXTS = [".ts", ".tsx"];
const SKIP_DIRS = new Set(["node_modules", ".next", ".claude", "__tests__"]);

/**
 * This file is itself under `__tests__`, which the walker skips — but the skip
 * is what keeps THIS docblock (and every other test's tombstone) out of the
 * scan. Tests legitimately name the deleted symbols while asserting they are
 * gone; only PRODUCTION source is scanned.
 */
function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (EXTS.some((e) => entry.endsWith(e)) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const SOURCE_FILES = CODE_ROOTS.flatMap((r) => walk(join(REPO_ROOT, r)));

/** rel path -> comment-stripped source, computed once. */
const CODE = new Map<string, string>(
  SOURCE_FILES.map((f) => [
    relative(REPO_ROOT, f).split(sep).join("/"),
    stripComments(readFileSync(f, "utf8")),
  ]),
);

function offenders(needle: string | RegExp): string[] {
  const re = typeof needle === "string" ? null : needle;
  const hits: string[] = [];
  for (const [rel, src] of CODE) {
    if (re ? re.test(src) : src.includes(needle as string)) hits.push(rel);
  }
  return hits.sort();
}

describe("the in-app warmup product stays deleted", () => {
  // ── Vacuity guards ────────────────────────────────────────────────────────
  // Everything below is a "no file contains X" assertion, which passes trivially
  // if the walker found nothing or the stripper blanked everything. Both are
  // checked first so a broken derivation is RED, not silently green.

  it("the walker found the production source tree", () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(800);
    for (const root of CODE_ROOTS) {
      expect(
        [...CODE.keys()].some((f) => f.startsWith(`${root}/`)),
        `no files scanned under ${root}/ — the walker or the roots list is broken`,
      ).toBe(true);
    }
  });

  it("comment-stripping preserved the real code (the stripper did not blank the tree)", () => {
    const total = [...CODE.values()].reduce(
      (n, s) => n + s.replace(/\s+/g, "").length,
      0,
    );
    expect(total).toBeGreaterThan(2_000_000);
    // A control: a symbol that DOES still exist must still be findable, so a
    // stripper that ate everything cannot make the bans below pass.
    expect(offenders("isBrandSponsoredCampaign").length).toBeGreaterThan(0);
    // ⚠️ REPAIRED 2026-08-26, and NOT a weakening — read before changing back.
    //
    // This line asserted `offenders("VaAssignment")`, which could never pass:
    // the capitalised model name appears in production source ONLY inside
    // comments, and this scan strips comments by design. In code the model is
    // always reached through the Prisma delegate `prisma.vaAssignment`. So the
    // control was red on every run — including at this branch's base commit,
    // before any warmup deletion — which made the whole file permanently red
    // and trained readers to ignore it.
    //
    // The delegate is the SAME subject (the VA↔creator roster link) and is a
    // STRONGER control here than the type name was: the roster is precisely
    // what has to SURVIVE the warmup deletion, and the bans below include
    // `prisma.vaWarmupTask` / `prisma.warmupTask`. If the stripper ever blanks
    // the tree, this delegate assertion goes red first.
    expect(offenders(/\bprisma\.vaAssignment\b/).length).toBeGreaterThan(0);
  });

  // ── A. Schema ─────────────────────────────────────────────────────────────
  const schema = readFileSync(join(REPO_ROOT, "prisma", "schema.prisma"), "utf8");
  /** Prisma uses `///` doc comments and `//` line comments; strip both. */
  const schemaCode = schema
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");

  it("the schema scan is not vacuous (a model that SHOULD exist is found)", () => {
    expect(schemaCode).toMatch(/^model VaAssignment \{/m);
    expect(schemaCode).toMatch(/^model ScheduledPost \{/m);
  });

  it.each([
    "WarmupTask",
    "VaWarmupTask",
    "WarmupEntitlement",
    "VaTrendAlert",
  ])("prisma/schema.prisma declares no `model %s`", (model) => {
    expect(schemaCode).not.toMatch(new RegExp(`^model ${model} \\{`, "m"));
    // …and no relation field may reference it either (a dangling relation would
    // fail `prisma validate`, but naming it in a live field is the real signal).
    expect(schemaCode).not.toMatch(new RegExp(`\\b${model}(\\[\\]|\\?)?\\s+@relation`));
  });

  it("prisma/schema.prisma declares no `enum WarmupTaskStatus`", () => {
    expect(schemaCode).not.toMatch(/^enum WarmupTaskStatus \{/m);
  });

  it.each([
    ["ConnectedAccount", "autoWarmup"],
    ["ScheduledPost", "warmupScheduled"],
    ["ScheduledPost", "recordWarmup"],
  ])("prisma/schema.prisma has no %s.%s column", (_model, column) => {
    expect(schemaCode).not.toMatch(new RegExp(`^\\s+${column}\\s+Boolean`, "m"));
  });

  // ── B. Runtime symbols ────────────────────────────────────────────────────
  it.each([
    // the bot's kill-switch + gates
    "WARMUP_FEATURE_ENABLED",
    "isWarmupEligibleAccount",
    "shouldScheduleWarmupAtCreation",
    "canCreateWarmupSession",
    "countWarmupSessionsCreatedToday",
    // the queues
    "warmupQueue",
    "cancelWarmupJobs",
    "vaWarmupReminderQueue",
    "vaWarmupReminderJobId",
    "engagementQueue",
    // the VA queue + per-post tasks
    "generateDailyWarmupTasks",
    "markMissedWarmupTasks",
    "mintWarmupTasks",
    "claimVaWarmupTask",
    "completeVaWarmupTask",
    "transferOrCancelVaWarmup",
    "getVaRunsheet",
    "getVaWarmupEvents",
    "buildWarmupIcs",
    // reminders
    "scheduleVaWarmupRemindersForUltraPost",
    "cancelVaWarmupReminderJobs",
    "processVaWarmupReminderJob",
    // the paid add-on
    "WarmupEntitlement",
    "isWarmupEntitled",
    "activeWarmupBrandIds",
    "activateWarmupEntitlement",
    "deactivateWarmupEntitlement",
    "setBotRunEnabled",
    "WARMUP_ADDON",
    "isWarmupPriceId",
    // the warmup-derived alert family
    "VA_WARMUP_BACKLOG",
    "VA_WARMUP_STRONG",
    "listVaTrendAlerts",
  ])("no production source references `%s`", (symbol) => {
    expect(offenders(symbol)).toEqual([]);
  });

  it("no production source reads a `vaWarmupTask` / `warmupTask` / `warmupEntitlement` prisma delegate", () => {
    expect(offenders(/\b(prisma|tx|client|db)\.vaWarmupTask\b/)).toEqual([]);
    expect(offenders(/\b(prisma|tx|client|db)\.warmupTask\b/)).toEqual([]);
    expect(offenders(/\b(prisma|tx|client|db)\.warmupEntitlement\b/)).toEqual([]);
    expect(offenders(/\b(prisma|tx|client|db)\.vaTrendAlert\b/)).toEqual([]);
  });

  it("no production source reads the deleted warmup env vars", () => {
    for (const envVar of [
      "WARMUP_FEATURE_ENABLED",
      "STRIPE_WARMUP_PRICE_ID",
      "STRIPE_WARMUP_YEARLY_PRICE_ID",
      "STRIPE_WARMUP_PRICE_LEGACY",
    ]) {
      expect(offenders(`process.env.${envVar}`)).toEqual([]);
    }
  });

  // ── C. Routes + pages ─────────────────────────────────────────────────────
  // Derived from the on-disk tree rather than a hand-list, so a warmup surface
  // under a name nobody predicted is still caught.
  const APP_FILES = walk(join(REPO_ROOT, "app")).map((f) =>
    relative(REPO_ROOT, f).split(sep).join("/"),
  );

  it("the app-tree scan is not vacuous", () => {
    expect(APP_FILES.length).toBeGreaterThan(200);
    expect(APP_FILES).toContain("app/va/approvals/page.tsx");
  });

  /**
   * DELIBERATELY KEPT, and the ONLY allowed `warmup` path segment under app/.
   *
   * `ConnectWarmupWarningModal` is user EDUCATION shown before EVERY social
   * OAuth connect: "only connect a warmed-up account — connecting a brand-new
   * or inactive account to autoposting risks a suspension or ban". It is advice
   * about the account the user picks, has NO connection to the deleted in-app
   * warmup product, and is still rendered from four live call sites
   * (AccountsContent, StepAccounts, JoinStepConnect, campaigns/[id]). This entry
   * is the visual-review harness page for it.
   */
  const ALLOWED_WARMUP_APP_PATHS = [
    "app/review/harness/connect-warmup-warning-modal/page.tsx",
  ];

  it("no app route or page lives under a `warmup` path segment (bar the connect-warning harness)", () => {
    const warmupPaths = APP_FILES.filter(
      (f) =>
        f.split("/").some((seg) => /warmup/i.test(seg)) &&
        !ALLOWED_WARMUP_APP_PATHS.includes(f),
    );
    expect(warmupPaths).toEqual([]);
  });

  it("the allowlisted connect-warning harness still exists (a stale allowlist hides drift)", () => {
    for (const allowed of ALLOWED_WARMUP_APP_PATHS) {
      expect(APP_FILES, `${allowed} is allowlisted but gone`).toContain(allowed);
    }
  });

  it.each([
    "app/va/today",
    "app/va/warmup",
    "app/va/overall",
    "app/api/va/today",
    "app/api/va/warmup",
    "app/api/va/warmup-task",
    "app/api/va/calendar",
    "app/api/va/calendar-url",
    "app/api/va/performance",
    "app/api/va/dashboard",
    "app/api/warmup-qa",
    "app/api/stripe/warmup-checkout",
    "app/api/accounts/[id]/auto-warmup",
  ])("the deleted surface %s does not exist", (path) => {
    const hits = APP_FILES.filter((f) => f.startsWith(`${path}/`));
    expect(hits).toEqual([]);
  });

  it("the VA workspace home is /va/approvals, not the deleted warmup runsheet", () => {
    const layout = CODE.get("app/va/layout.tsx");
    expect(layout, "app/va/layout.tsx not found — re-point this guard").toBeDefined();
    expect(layout).toContain('const VA_HOME = "/va/approvals"');
    expect(layout).not.toContain("/va/today");
  });
});
