/**
 * ⛳ A BATCH-PLANNED ROW MUST BE INVISIBLE TO THE DRIVE TARGETLESS-SHELL SWEEP.
 *
 * ═══ THE FAILURE THIS PREVENTS, IN FULL ════════════════════════════════════
 * `recoverDriveTargetlessShells` (lib/drive/recover-targetless-shells.ts) exists
 * to heal crash orphans: rows that landed with a Video and, because the process
 * died between two awaits, no `PostTarget`. It finds them with
 *
 *     videoId: { not: null },  targets: { none: {} },
 *     video: { driveFileId: { not: null } }
 *
 * and then, if the campaign has an active `DriveWatchFolder`, REBUILDS the
 * targets from that folder's `postToAccountIds` and RE-ENQUEUES the publish.
 *
 * A batch-planned row is `videoId != null, targets none` BY DESIGN — the
 * creator deliberately planned a video WITHOUT choosing where it goes. So the
 * only thing standing between "I planned twenty videos for next week" and
 * "Ripple published twenty videos to my accounts by itself" is the third
 * predicate: the `Video` must have NO `driveFileId`.
 *
 * That holds today because the batch's Drive source goes through
 * `POST /api/videos/from-drive` — the single-link importer, which stores no
 * dedupe marker — and NOT through `from-drive-batch` or the watch worker, both
 * of which do set one. That is a load-bearing choice hidden inside a URL
 * string, which is exactly the kind of thing that gets "tidied" into the
 * bulk endpoint by someone optimising a round trip.
 *
 * The cost of the choice is honest and small: re-importing the same Drive file
 * twice makes two Video rows. Losing a planned batch to an automatic publish is
 * not small.
 *
 * ⚠️ THIS IS A SOURCE SCAN, so every assertion below is about a CALL or a
 * WRITE, never about an import — an unused leftover import satisfies a
 * substring check and proves nothing. Each one has a guard-the-guard beside it.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

const RUN = read("lib/planner/batch-plan-run.ts");
const FROM_DRIVE = read("app/api/videos/from-drive/route.ts");
const SWEEP = read("lib/drive/recover-targetless-shells.ts");
const BATCH_ROUTE = read("app/api/posts/batch-plan/route.ts");

/** Strip comments — a docblock naming an endpoint is documentation. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");
}

describe("the sweep's exemption is real", () => {
  it("recoverDriveTargetlessShells only claims rows whose Video HAS a driveFileId", () => {
    // If this predicate is ever dropped, the sweep starts claiming every
    // targetless video row in the product — including every batch-planned one
    // and every EDIT_REQUEST_DELIVERY one — and the guard below becomes moot.
    expect(code(SWEEP)).toMatch(/video:\s*\{\s*driveFileId:\s*\{\s*not:\s*null\s*\}/);
  });

  it("…and it really does rebuild targets and re-enqueue a publish", () => {
    // The reason the exemption matters. Without these two the worst case would
    // be a stray alert, not a post nobody asked for.
    expect(code(SWEEP)).toContain("postTarget.createMany");
    expect(code(SWEEP)).toContain("reEnqueueScheduledPublish");
  });

  it("GUARDS THE GUARD: the comment stripper does not blind the scan", () => {
    expect(code("/* video: { driveFileId: { not: null } } */\nconst x = 1;")).not.toMatch(
      /driveFileId/,
    );
    expect(code("const y = { driveFileId: 1 };")).toContain("driveFileId");
  });
});

describe("the batch's Drive source stores no dedupe marker", () => {
  it("⛳ the run CALLS /api/videos/from-drive, not the batch importer", () => {
    // A CALL, not an import: `deps.fetch("/api/videos/from-drive", …)`.
    expect(code(RUN)).toMatch(/fetch\(\s*"\/api\/videos\/from-drive"/);
  });

  it("⛳ the run never calls from-drive-batch or the folder-scoped importers", () => {
    // `from-drive-batch` DOES write `driveFileId` (it needs the dedupe marker
    // for re-import protection) and it also creates targets and publish jobs.
    // Routing the batch through it would arm the sweep AND publish the rows.
    const src = code(RUN);
    expect(src).not.toContain("from-drive-batch");
    expect(src).not.toContain("from-drive-folder");
  });

  it("⛳ POST /api/videos/from-drive writes NO driveFileId on the Video it creates", () => {
    // The property the whole exemption rests on. Adding the marker here would
    // silently arm the sweep for every batch-planned Drive row.
    const src = code(FROM_DRIVE);
    expect(src).toContain("prisma.video.create");
    expect(src).not.toContain("driveFileId");
  });

  it("GUARDS THE GUARD: the driveFileId detector really can fire", () => {
    // The watch worker DOES set it — so a green result above is a
    // fact about from-drive, not a broken matcher.
    expect(code(read("worker/index.ts"))).toContain("driveFileId");
  });
});

describe("the batch route mints nothing that could publish itself", () => {
  it("never creates a PostTarget and never enqueues", () => {
    const src = code(BATCH_ROUTE);
    expect(src).not.toContain("postTarget");
    expect(src).not.toContain("enqueueScheduledPublish");
    expect(src).not.toContain("publishJobId");
  });

  /**
   * ⚠️ THE DECLARATION IS BACK — THIS CASE WAS INVERTED ONCE, AND IS INVERTED
   * BACK (V2 catch-up, 2026-08-26).
   *
   * It used to assert `hasTargets: false / willPublish: false` on the intent
   * V2's route hands `createScheduledPostRow`. When the production re-port
   * briefly replaced that route with one writing rows through a bare
   * `prisma.scheduledPost.create`, there was no intent object left to declare
   * anything ON, so the case was rewritten to assert ABSTENTION from the seam.
   *
   * V2's route is restored and imports `@/lib/scheduling/create` again, so
   * abstention is now false and the original, stronger form is the true one:
   * the route does not merely avoid the seam, it goes THROUGH the seam and
   * tells it the truth. Declaring is better than abstaining — `hasTargets` and
   * `willPublish` are read by lib/scheduling/hooks.ts and
   * lib/scheduling/destination.ts, so a route that lied here would arm the
   * publish rail while this file's sibling case still saw no `postTarget`.
   *
   * THE GUARANTEE NEVER MOVED across either inversion, and is still asserted
   * twice over: the case above proves this route mints no PostTarget and
   * enqueues nothing; this one proves the intent it hands the seam says the
   * same thing.
   */
  it("declares hasTargets:false / willPublish:false to the publish seam", () => {
    const src = code(BATCH_ROUTE);
    // It really does go through the seam — otherwise the two scans below would
    // pass vacuously on a route that declares nothing at all.
    expect(src).toContain("createScheduledPostRow");
    expect(src).toMatch(/origin:\s*"BATCH_PLAN"/);
    expect(src).toMatch(/hasTargets:\s*false/);
    expect(src).toMatch(/willPublish:\s*false/);
    // …and it really is minting rows.
    expect(src).toContain("scheduledPost.create");
  });

  it("GUARDS THE GUARD: the declaration scans can fail on a lying intent", () => {
    // Without this, a typo in either regex would make the case above green
    // against a route that declares `willPublish: true`.
    expect(/willPublish:\s*false/.test('{ willPublish: true }')).toBe(false);
    expect(/hasTargets:\s*false/.test('{ hasTargets: true }')).toBe(false);
    expect(/willPublish:\s*false/.test('{ willPublish: false }')).toBe(true);
  });

  it("GUARDS THE GUARD: the sibling that DOES use the seam declares willPublish:false", () => {
    // If this ever goes green-by-vacuum (the draft route stops using the seam
    // too) the declaration form has no live consumer left and the note above
    // needs rewriting rather than trusting.
    const draft = code(read("app/api/posts/draft/route.ts"));
    expect(draft).toContain("createScheduledPostRow");
    expect(draft).toMatch(/willPublish:\s*false/);
    expect(draft).toMatch(/hasTargets:\s*false/);
  });
});
