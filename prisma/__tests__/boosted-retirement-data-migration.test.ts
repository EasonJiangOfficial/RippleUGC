/**
 * Guard on the Boosted retirement data migration's PREDICATES.
 *
 * Owner, 2026-10-21: "revert all boosted camapigns to normal". Answers the same
 * day: boosted deals = "Convert + in-app prompt"; credits = "Editing only, no
 * refund". `20261022100000_boosted_retirement_data` runs once against
 * production, so its guards are asserted here rather than trusted to review,
 * the same treatment `v2-all-users-to-lite-migration.test.ts` gives its one-shot.
 *
 * This reads the checked-in SQL (the artifact that ships), pulls each guard out
 * of it, and evaluates the status lists against fixtures. The QA-lane test
 * `__tests__/qa/boosted-retirement-migration/` runs the same file on Postgres.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DIR = "20261022100000_boosted_retirement_data";
const MIGRATIONS = join(process.cwd(), "prisma", "migrations");
const SQL = readFileSync(join(MIGRATIONS, DIR, "migration.sql"), "utf8");

/** Comments stripped, whitespace normalised, split into statements. */
const STATEMENTS = SQL.split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join(" ")
  .replace(/\s+/g, " ")
  .split(";")
  .map((s) => s.trim())
  .filter(Boolean);

const find = (needle: string) => {
  const i = STATEMENTS.findIndex((s) => s.includes(needle));
  return { i, sql: STATEMENTS[i] ?? "" };
};
const CANCEL = find('UPDATE "ScheduledPost"');
const TARGET_INTENT = find('UPDATE "PostTarget" t SET "igFacebookCrosspost" = NULL');
const FOLDER_ACCOUNTS = find('UPDATE "DriveWatchFolder" f SET "postToAccountIds"');
const FOLDER = find('UPDATE "DriveWatchFolder" SET "premiumRail" = NULL');
const DETACH = find('UPDATE "ConnectedAccount"');
const CONVERT = find('UPDATE "Campaign"');
const REVOKE = find('UPDATE "SwelloCreatorMapping"');

/** The quoted values of the first `<col> IN (...)` / `NOT IN (...)` after `anchor`. */
function inList(sql: string, anchor: string): string[] {
  const at = sql.indexOf(anchor);
  const m = /IN \(([^)]*)\)/.exec(sql.slice(at + anchor.length));
  return (m?.[1] ?? "").split(",").map((s) => s.trim().replace(/^'|'$/g, "")).filter(Boolean);
}

const POST_STATUSES = ["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "CANCELLED", "REJECTED"];

describe("boosted_retirement_data — shape", () => {
  it("is exactly the seven statements, in order, with no DDL and no destructive verb", () => {
    expect(STATEMENTS).toHaveLength(7);
    for (const step of [CANCEL, TARGET_INTENT, FOLDER_ACCOUNTS, FOLDER, DETACH, CONVERT, REVOKE]) expect(step.i).toBeGreaterThan(-1);
    expect([CANCEL.i, TARGET_INTENT.i, FOLDER_ACCOUNTS.i, FOLDER.i, DETACH.i, CONVERT.i, REVOKE.i]).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const upper = STATEMENTS.join(" ").toUpperCase();
    for (const verb of ["DELETE ", "DROP ", "TRUNCATE", "ALTER ", "CREATE ", "BEGIN", "COMMIT"]) expect(upper).not.toContain(verb);
  });

  it("every UPDATE carries a WHERE, so a second run matches nothing", () => {
    for (const s of STATEMENTS) {
      for (const part of s.split(/(?=UPDATE ")/).filter((p) => p.startsWith("UPDATE "))) {
        expect(part, part).toMatch(/ WHERE /);
      }
    }
  });

  it("never writes money, views, Swello operations or plans", () => {
    const all = STATEMENTS.join(" ");
    for (const table of ["CreditAccount", "CreditLedgerEntry", "PlatformPost", "SwelloOperation", "SwelloAccountMapping", "User"]) {
      expect(all).not.toMatch(new RegExp(`(UPDATE|INSERT INTO|DELETE FROM) "${table}"`));
    }
  });

  it("sorts after the migration that adds Campaign.boostUnpaidAt", () => {
    expect(existsSync(join(MIGRATIONS, "20261019120000_campaign_boost_unpaid_at"))).toBe(true);
    const dirs = readdirSync(MIGRATIONS).sort();
    expect(dirs.indexOf(DIR)).toBeGreaterThan(dirs.indexOf("20261019120000_campaign_boost_unpaid_at"));
  });
});

describe("(a) close out unsent boosted-shaped posts", () => {
  const opens = inList(CANCEL.sql, 'WHERE p."status"');
  // SPEC CHANGE (review F3): REJECTED is resubmittable, so it is open too.
  // SPEC CHANGE (review F1, 2026-10-22): the Swello evidence now holds back
  // EVERY open status, not only PUBLISHING. A SCHEDULED Swello post whose
  // operation saw it post was being marked CANCELLED.
  it("moves SCHEDULED, PENDING_APPROVAL and REJECTED unless Swello has it, PUBLISHING conditionally, and no settled status", () => {
    expect(POST_STATUSES.filter((s) => opens.includes(s))).toEqual(["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "REJECTED"]);
    expect(CANCEL.sql).toContain(`FROM shaped WHERE NOT at_swello AND ("status" <> 'PUBLISHING' OR NOT went_out)`);
  });

  it("moves a PUBLISHING row only when no target says it went out", () => {
    expect(CANCEL.sql).toContain(`EXISTS (SELECT 1 FROM "PostTarget" s WHERE s."scheduledPostId" = p."id" AND (s."status" = 'PUBLISHED' OR s."providerPostId" IS NOT NULL OR s."platformPostId" IS NOT NULL OR s."publishedAt" IS NOT NULL)) AS went_out`);
  });

  // Review F1, F2 and F4: posted, or a schedule Swello may still publish. A
  // non-terminal remote status is live whatever remoteScheduledFor says, and a
  // CANCEL only clears the SAME account mapping's schedule, made before it.
  it("holds back any open post AT SWELLO: posted, or a live schedule with no later confirmed CANCEL for its own account", () => {
    expect(CANCEL.sql).toContain(`EXISTS (SELECT 1 FROM "SwelloOperation" o WHERE o."scheduledPostId" = p."id" AND (o."remotePostedAt" IS NOT NULL OR o."remoteStatus" = 'posted' OR (`);
    expect(CANCEL.sql).toContain(`o."action" IN ('SCHEDULE', 'PATCH') AND o."state" NOT IN ('REFUSED', 'CANCEL_CONFIRMED')`);
    expect(CANCEL.sql).toContain(`AND (o."remoteStatus" IN ('scheduled', 'queued', 'assigned', 'in progress') OR (o."remoteStatus" IS NULL AND o."remoteScheduledFor" > now()))`);
    expect(CANCEL.sql).toContain(`AND NOT EXISTS (SELECT 1 FROM "SwelloOperation" c WHERE c."scheduledPostId" = o."scheduledPostId" AND c."accountMappingId" = o."accountMappingId" AND c."action" = 'CANCEL' AND c."state" = 'CANCEL_CONFIRMED' AND c."createdAt" >= o."createdAt")))) AS at_swello`);
  });

  it("the runbook's query 7 uses the same live rule, paired per account mapping", () => {
    const norm = (t: string) => t.replace(/\s+/g, " ");
    const runbook = norm(readFileSync(join(process.cwd(), "docs/V2-DEPLOY-RUNBOOK.md"), "utf8"));
    const q7 = runbook.slice(runbook.indexOf("-- 7. Swello schedules still live at Swello."), runbook.indexOf("-- After the deploy only: the post log rows"));
    expect(q7).toContain(`AND (o."remoteStatus" IN ('scheduled', 'queued', 'assigned', 'in progress') OR (o."remoteStatus" IS NULL AND o."remoteScheduledFor" > now()))`);
    expect(q7).toContain(`AND c."accountMappingId" = o."accountMappingId" AND c.action = 'CANCEL' AND c.state = 'CANCEL_CONFIRMED' AND c."createdAt" >= o."createdAt"`);
  });

  // Review F6: 1c is built from step 1's own `shaped`, so a target-only row it keeps is listed too.
  it("the runbook's query 1c lists every shaped row step 1 keeps", () => {
    const runbook = readFileSync(join(process.cwd(), "docs/V2-DEPLOY-RUNBOOK.md"), "utf8").replace(/\s+/g, " ");
    expect(runbook).toContain(`FROM shaped s JOIN "ScheduledPost" p ON p.id = s.id WHERE s.id NOT IN (SELECT id FROM step1);`);
  });

  // SPEC CHANGE (close-out concern a, 2026-10-22): a post with a PUBLISHED
  // target is never marked CANCELLED. It settles like derivePublishStatus.
  it("never cancels a post with a PUBLISHED target: it settles PUBLISHED or PARTIALLY_PUBLISHED", () => {
    expect(CANCEL.sql).toContain(`EXISTS (SELECT 1 FROM "PostTarget" s WHERE s."scheduledPostId" = p."id" AND s."status" = 'PUBLISHED') AS published`);
    expect(CANCEL.sql).toContain(`NOT EXISTS (SELECT 1 FROM "PostTarget" s WHERE s."scheduledPostId" = p."id" AND s."status" <> 'PUBLISHED') AS all_published`);
    expect(CANCEL.sql).toContain(`CASE WHEN NOT published THEN 'CANCELLED' WHEN all_published THEN 'PUBLISHED' ELSE 'PARTIALLY_PUBLISHED' END AS next`);
    // The creativePhase writeSettledPostStatus writes on the same transition.
    expect(CANCEL.sql).toContain(`"creativePhase" = CASE m.next WHEN 'PUBLISHED' THEN 'POSTED'::"CreativePhase" WHEN 'PARTIALLY_PUBLISHED' THEN 'ERROR'::"CreativePhase" ELSE p."creativePhase" END`);
  });

  it("the runbook's pre-flight step1 is a verbatim copy of the migration's predicate", () => {
    const norm = (t: string) => t.replace(/\s+/g, " ");
    const predicate = norm(SQL.slice(SQL.indexOf("WITH shaped AS ("), SQL.indexOf("), closed AS (")));
    expect(predicate.length).toBeGreaterThan(500);
    expect(norm(readFileSync(join(process.cwd(), "docs/V2-DEPLOY-RUNBOOK.md"), "utf8"))).toContain(predicate);
  });

  it("matches premiumRail, a Swello transport, or a target only the boosted rail could send", () => {
    expect(CANCEL.sql).toContain(`AND (p."premiumRail" = true OR p."publishTransport" IN ('SWELLO', 'SWELLO_PENDING') OR EXISTS (`);
    // Review F2: the enqueue refusal's own predicate (explicitSwelloIntentWhere).
    expect(CANCEL.sql).toContain(`(s."swelloUseAccountDefaults" = true OR s."igFacebookCrosspost" IS NOT NULL OR a."provider" = 'PARTNER'`);
    // Tokenless only on a BOOSTED deal: a deauthorised own account is not boosted.
    expect(CANCEL.sql).toContain(`OR (btrim(a."accessToken", E' \\t\\r\\n') = '' AND a."campaignId" IN (SELECT "id" FROM "Campaign" WHERE "fulfilment" = 'BOOSTED'))`);
  });

  it("runs before the fulfilment flip it keys on", () => {
    expect(CANCEL.i).toBeLessThan(CONVERT.i);
  });

  it("writes the settled status, clears the job, and logs the exact copy once per moved post", () => {
    expect(CANCEL.sql).toContain(`SET "status" = m.next::"PostStatus", "publishJobId" = NULL`);
    expect(CANCEL.sql).toContain(`'INFO', 'Boosted posting has ended'`);
    expect(CANCEL.sql).toMatch(/INSERT INTO "PostLog" .* FROM closed c$/);
  });

  it("cancels only the unsent targets of the posts it cancelled", () => {
    expect(CANCEL.sql).toContain(`FROM closed c WHERE t."scheduledPostId" = c."id"`);
    expect(POST_STATUSES.filter((s) => inList(CANCEL.sql, 'AND t."status"').includes(s))).toEqual(["PENDING_APPROVAL", "SCHEDULED", "PUBLISHING", "REJECTED"]);
  });
});

describe("(b) and (c) clear Swello intent", () => {
  it("targets: the four intent columns, never igTrialReelType, never a sent or terminal row", () => {
    for (const col of ["igFacebookCrosspost", "swelloUseAccountDefaults", "swelloTrialReel", "tiktokSoundUrl"]) {
      expect(TARGET_INTENT.sql).toContain(`"${col}" = NULL`);
      expect(TARGET_INTENT.sql).toContain(`t."${col}" IS NOT NULL`);
    }
    expect(TARGET_INTENT.sql).not.toContain("igTrialReelType");
    expect(inList(TARGET_INTENT.sql, 't."status" NOT')).toEqual(["PUBLISHED", "FAILED", "CANCELLED"]);
    expect(inList(TARGET_INTENT.sql, 'p."status" NOT')).toEqual(["PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "CANCELLED"]);
  });

  it("Drive folders: all five intent columns, guarded on any being set", () => {
    for (const col of ["premiumRail", "igFacebookCrosspost", "swelloUseAccountDefaults", "swelloTrialReel", "tiktokSoundUrl"]) {
      expect(FOLDER.sql).toContain(`"${col}" = NULL`);
      expect(FOLDER.sql).toContain(`"${col}" IS NOT NULL`);
    }
  });
});

describe("(c1) boosted-rail Drive folders lose their stored posting accounts", () => {
  it("empties postToAccountIds only on BOOSTED deals whose folder did not choose the normal rail", () => {
    expect(FOLDER_ACCOUNTS.sql).toContain(`SET "postToAccountIds" = ARRAY[]::text[]`);
    expect(FOLDER_ACCOUNTS.sql).toContain(`c."fulfilment" = 'BOOSTED'`);
    expect(FOLDER_ACCOUNTS.sql).toContain(`f."premiumRail" IS DISTINCT FROM false`);
    expect(FOLDER_ACCOUNTS.sql).toContain(`cardinality(f."postToAccountIds") > 0`);
  });

  it("runs BEFORE premiumRail is cleared and before the fulfilment flip it keys on", () => {
    expect(FOLDER_ACCOUNTS.i).toBeLessThan(FOLDER.i);
    expect(FOLDER_ACCOUNTS.i).toBeLessThan(CONVERT.i);
  });
});

describe("(d)-(f) deals and mappings", () => {
  it("detaches only partner or tokenless rows, only on BOOSTED deals, and never disconnects", () => {
    expect(DETACH.sql).toContain(`SET "campaignId" = NULL WHERE "campaignId" IN (SELECT "id" FROM "Campaign" WHERE "fulfilment" = 'BOOSTED')`);
    expect(DETACH.sql).toContain(`AND ("provider" = 'PARTNER' OR btrim("accessToken"`);
    expect(DETACH.sql).not.toContain("disconnectedAt");
  });

  it("detaches BEFORE the fulfilment flip it keys on", () => {
    expect(DETACH.i).toBeLessThan(CONVERT.i);
  });

  it("converts every BOOSTED deal, keeps boostedAt as the converted-deal marker", () => {
    expect(CONVERT.sql).toContain(`SET "fulfilment" = 'NORMAL'`);
    expect(CONVERT.sql).toContain(`"boostUnpaidAt" = NULL`);
    expect(CONVERT.sql).toContain(`"boostedAt" = COALESCE("boostedAt", "updatedAt")`);
    expect(CONVERT.sql).toMatch(/WHERE "fulfilment" = 'BOOSTED'$/);
    expect(CONVERT.sql).not.toContain("archivedAt");
    for (const kept of ["partnerCallBookedAt", "boostRequestedAt", "boostedFacebookCrosspost"]) expect(CONVERT.sql).not.toContain(kept);
  });

  it("revokes only unrevoked mappings and keeps the rows", () => {
    expect(REVOKE.sql).toMatch(/SET "revokedAt" = CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL$/);
  });
});

describe("the seeds stop writing BOOSTED", () => {
  it.each(["scripts/qa/seed/seed.mts", "scripts/seed-trial-owner-testing.mts"])("%s seeds a converted NORMAL deal", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    expect(src).not.toMatch(/fulfilment:\s*"BOOSTED"/);
    expect(src).toMatch(/boostedAt:\s*(NOW|now)\b/);
  });
});
