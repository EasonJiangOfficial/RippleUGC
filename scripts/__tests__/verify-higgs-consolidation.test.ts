/**
 * scripts/verify-higgs-consolidation.ts - the classification logic, with no database.
 * The real-Postgres run (migrate deploy + this verifier on every variant) is
 * integration/higgs-consolidation-migration.integration.test.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classify, DEST, DEST_ACCOUNTS, DEST_FOLDER, DEST_PAY, DEST_POSTS, DEST_TARGETS, MASTER, MIGRATION, OWNER,
  SOURCE, SOURCE_ACCOUNTS, SOURCE_FOLDER, SOURCE_PAY, SOURCE_POSTS, SOURCE_TARGETS, type HiggsFacts,
} from "../verify-higgs-consolidation";

const moved = (): HiggsFacts => ({
  ledger: "applied",
  source: { exists: true, archived: true, archiveReason: "MANUAL", masterCampaignIdNull: true, posts: 0, accounts: 0, folders: 0, otherFkRefs: 0, replicas: 0, adminConnections: 0, payRecords: 0 },
  dest: { exists: true, active: true, inMaster: true, ownerActiveMemberRows: 1, posts: 56, accounts: 6, folders: 2, distinctDriveFolders: 2, payRecords: 88, pinnedPayRecords: 88 },
  accounts: { sourcePinnedOnSource: 0, sourcePinnedOnDest: 3, destPinnedOnDest: 3, pinnedLivePostForMe: 6 },
  folders: { sourceFolder: "dest", destFolder: "dest", routesIntact: true },
  posts: { sourcePinnedExisting: 26, destPinnedExisting: 30, sourcePinnedOnSource: 0, sourcePinnedOnDest: 26, destPinnedOnDest: 30, sourcePinnedWithSourceFolder: 26, destPinnedWithDestFolder: 30, pinnedTargets: 78, pinnedTargetsOffDest: 0 },
});

const untouched = (): HiggsFacts => ({
  ledger: "applied",
  source: { exists: true, archived: false, archiveReason: null, masterCampaignIdNull: true, posts: 26, accounts: 3, folders: 1, otherFkRefs: 0, replicas: 0, adminConnections: 0, payRecords: 31 },
  dest: { exists: true, active: true, inMaster: true, ownerActiveMemberRows: 1, posts: 30, accounts: 3, folders: 1, distinctDriveFolders: 1, payRecords: 57, pinnedPayRecords: 57 },
  accounts: { sourcePinnedOnSource: 3, sourcePinnedOnDest: 0, destPinnedOnDest: 3, pinnedLivePostForMe: 6 },
  folders: { sourceFolder: "source", destFolder: "dest", routesIntact: true },
  posts: { sourcePinnedExisting: 26, destPinnedExisting: 30, sourcePinnedOnSource: 26, sourcePinnedOnDest: 0, destPinnedOnDest: 30, sourcePinnedWithSourceFolder: 26, destPinnedWithDestFolder: 30, pinnedTargets: 78, pinnedTargetsOffDest: 33 },
});

describe("classify", () => {
  it("MOVED when every post-condition holds", () => {
    expect(classify(moved())).toEqual({ verdict: "MOVED", failed: [] });
  });

  it("MOVED tolerates growth after the move: new posts, targets and pay rows (the pinned ones all still there)", () => {
    const f = moved();
    f.dest.posts = 70;
    f.dest.payRecords = 120;
    expect(classify(f).verdict).toBe("MOVED");
  });

  it("MOVED when an EMPTY pinned shell was deleted (before or after the move): it carried no target", () => {
    const f = moved();
    f.posts.sourcePinnedExisting = 25;
    f.posts.sourcePinnedOnDest = 25;
    f.posts.sourcePinnedWithSourceFolder = 25;
    f.posts.destPinnedExisting = 29;
    f.posts.destPinnedOnDest = 29;
    f.posts.destPinnedWithDestFolder = 29;
    expect(classify(f)).toEqual({ verdict: "MOVED", failed: [] });
  });

  it("SKIPPED when nothing moved, whether the migration ran or not", () => {
    expect(classify(untouched()).verdict).toBe("SKIPPED");
    expect(classify({ ...untouched(), ledger: "absent" }).verdict).toBe("SKIPPED");
  });

  it("SKIPPED still holds when the pre-state drifted in a way that made the migration skip", () => {
    const f = untouched();
    f.source.payRecords = 32; // the drifted-count variant
    f.source.adminConnections = 1; // the AdminAccountConnection variant
    expect(classify(f).verdict).toBe("SKIPPED");
  });

  it.each<[string, (f: HiggsFacts) => void]>([
    ["ledger row absent", (f) => { f.ledger = "absent"; }],
    ["ledger row failed", (f) => { f.ledger = "failed"; }],
    ["archived with another reason", (f) => { f.source.archiveReason = "ABSORBED_DUPLICATE"; }],
    ["source not archived", (f) => { f.source.archived = false; f.source.archiveReason = null; }],
    ["a post left on the source", (f) => { f.source.posts = 1; }],
    ["an account left on the source", (f) => { f.source.accounts = 1; f.accounts.sourcePinnedOnDest = 2; f.dest.accounts = 5; }],
    ["the folder left on the source", (f) => { f.source.folders = 1; f.folders.sourceFolder = "source"; f.dest.folders = 1; }],
    ["a route changed", (f) => { f.folders.routesIntact = false; }],
    ["a pinned post off dest", (f) => { f.posts.sourcePinnedOnDest = 25; }],
    ["a pinned dest post off dest", (f) => { f.posts.destPinnedOnDest = 29; }],
    ["a pinned post with targets gone", (f) => { f.posts.sourcePinnedExisting = 25; f.posts.sourcePinnedOnDest = 25; f.posts.sourcePinnedWithSourceFolder = 25; f.posts.pinnedTargets = 75; }],
    ["provenance lost", (f) => { f.posts.sourcePinnedWithSourceFolder = 25; }],
    ["a target lost", (f) => { f.posts.pinnedTargets = 77; }],
    ["a target account off dest", (f) => { f.posts.pinnedTargetsOffDest = 1; }],
    ["a pay record lost", (f) => { f.dest.payRecords = 87; f.dest.pinnedPayRecords = 87; }],
    // Growth cannot hide a loss: the count is unchanged, a pinned id is gone.
    ["a pay record lost while the scraper added one", (f) => { f.dest.pinnedPayRecords = 87; }],
    ["a target lost while a shell was filled", (f) => { f.posts.pinnedTargets = 77; }],
    ["a disconnected account", (f) => { f.accounts.pinnedLivePostForMe = 5; }],
    ["a second active member row", (f) => { f.dest.ownerActiveMemberRows = 2; }],
    ["an FK row left on the source", (f) => { f.source.otherFkRefs = 1; }],
  ])("PARTIAL when %s", (name, mutate) => {
    const f = moved();
    mutate(f);
    const { verdict, failed } = classify(f);
    expect(verdict, name).toBe("PARTIAL");
    expect(failed.length).toBeGreaterThan(0);
  });

  it("PARTIAL, not SKIPPED, when only some of the source moved", () => {
    const f = untouched();
    f.accounts.sourcePinnedOnSource = 2;
    f.accounts.sourcePinnedOnDest = 1;
    expect(classify(f).verdict).toBe("PARTIAL");
    const g = untouched();
    g.posts.sourcePinnedOnDest = 1;
    expect(classify(g).verdict).toBe("PARTIAL");
  });
});

describe("pins match the migration", () => {
  const sql = readFileSync(join(__dirname, "../../prisma/migrations", MIGRATION, "migration.sql"), "utf8");
  const array = (name: string) => {
    const m = sql.match(new RegExp(`${name}\\s+CONSTANT text\\[\\] := ARRAY\\[([^\\]]*)\\]`));
    return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
  };
  const scalar = (name: string) => sql.match(new RegExp(`${name}\\s+CONSTANT \\S+\\s+:= '([^']+)'`))?.[1];

  it("names its own directory", () => expect(scalar("c_self")).toBe(MIGRATION));
  it("pins the same deals and owner", () => {
    expect([scalar("c_src"), scalar("c_dst"), scalar("c_master"), scalar("c_owner")]).toEqual([SOURCE, DEST, MASTER, OWNER]);
    expect([scalar("c_src_folder"), scalar("c_dst_folder")]).toEqual([SOURCE_FOLDER, DEST_FOLDER]);
  });
  it("pins the same accounts and posts, sorted as Postgres COLLATE \"C\" sorts them", () => {
    for (const [name, ids] of [["c_src_accounts", SOURCE_ACCOUNTS], ["c_dst_accounts", DEST_ACCOUNTS], ["c_src_posts", SOURCE_POSTS], ["c_dst_posts", DEST_POSTS]] as const) {
      expect(array(name), name).toEqual(ids);
      expect([...ids].sort(), `${name} sorted`).toEqual(ids);
    }
    expect([SOURCE_POSTS.length, DEST_POSTS.length]).toEqual([26, 30]);
  });
  it("pins every target and pay row by id, the same ids as the verifier, and floors nothing", () => {
    for (const [name, ids, n] of [["c_src_targets", SOURCE_TARGETS, 33], ["c_dst_targets", DEST_TARGETS, 45], ["c_src_pay", SOURCE_PAY, 31], ["c_dst_pay", DEST_PAY, 57]] as const) {
      expect(array(name), name).toEqual(ids);
      expect([...ids].sort(), `${name} sorted`).toEqual(ids);
      expect(ids.length, name).toBe(n);
    }
    // Each pinned set is compared whole, so growth elsewhere cannot cover a lost row.
    expect(sql).toContain(`WHERE id = ANY (c_src_targets) AND "scheduledPostId" = ANY (c_src_posts)) <> cardinality(c_src_targets)`);
    expect(sql).toContain(`WHERE id = ANY (c_dst_pay) AND "connectedAccountId" = ANY (c_dst_accounts)) <> cardinality(c_dst_pay)`);
    expect(sql).not.toMatch(/_min\b|\) < c_/);
    expect(sql).not.toMatch(/IS DISTINCT FROM c_(src|dst)_posts/);
  });
  it("locks what its guards read: posts holding a source-account target, and the admin-connection table", () => {
    expect(sql).toMatch(/OR id IN \(SELECT "scheduledPostId" FROM "PostTarget" WHERE "connectedAccountId" = ANY \(c_src_accounts\)\)\s+ORDER BY id FOR UPDATE/);
    expect(sql).toContain(`LOCK TABLE "AdminAccountConnection" IN SHARE MODE;`);
  });
  it("archives MANUAL, and never writes the destination Campaign row", () => {
    expect(sql).toContain(`"archiveReason" = 'MANUAL'`);
    expect(sql).not.toMatch(/UPDATE "Campaign"[^;]*c_dst/);
  });
  it("catches every error, so it can never fail a deploy", () => {
    expect(sql).toMatch(/WHEN OTHERS THEN\s+RAISE WARNING 'HIGGS_CONSOLIDATION_SKIPPED HIGGS_SKIP_UNEXPECTED/);
    expect(sql).toMatch(/WHEN query_canceled THEN/);
    expect(sql).toContain("set_config('lock_timeout', '10s', true)");
  });
});
