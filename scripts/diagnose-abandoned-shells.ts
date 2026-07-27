/**
 * READ-ONLY diagnosis of the `SCHEDULED_SHELLS_ABANDONED` alert.
 *
 * The alert had accumulated 2,439 occurrences for the SAME 7 rows. Two very
 * different bugs produce that number and a count alone cannot tell them apart:
 *
 *   A. The detector is RIGHT and the rows really are dead — in which case the
 *      bug is that the cron has no way to CONCLUDE, so it re-detects forever.
 *   B. The detector is WRONG — the rows are live work its predicate
 *      mis-classifies — in which case cancelling them would destroy real data
 *      and muting the alert would hide a real backlog.
 *
 * So this script prints, for every row the cron's `skippedAbandoned` predicate
 * currently matches, the FULL evidence needed to tell A from B: which half of
 * the `videoId IS NULL OR targets IS EMPTY` disjunction it matched, every
 * production marker the predicate checks, the fields it does NOT check
 * (description, creativePhase, publishJobId, editor state, Drive fill,
 * review-link state), the row's age, and its PostLog tail.
 *
 * It also dumps the SystemAlert row itself — occurrenceCount, first/last seen,
 * and the persisted `context.setFingerprint` — because the re-alert
 * suppression added in #783 keys off exactly that, and "suppression is
 * installed" is not the same claim as "suppression is working".
 *
 *   DOTENV_CONFIG_PATH=.env.local npx tsx scripts/diagnose-abandoned-shells.ts
 *
 * SELECT only. No flags, no `--apply`, nothing is written. The mutation for
 * these rows already exists and is dry-run-by-default:
 * `scripts/cleanup-abandoned-shells.ts`.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { buildAbandonedShellWhere } from "./cleanup-abandoned-shells";
import { OVERDUE_GRACE_MS } from "@/lib/posts/recover-scheduled";

function ageDays(from: Date, now: number): string {
  return ((now - from.getTime()) / 86_400_000).toFixed(1);
}

async function main(): Promise<void> {
  const now = Date.now();
  console.log(
    `[diagnose-abandoned-shells] READ-ONLY · now=${new Date(now).toISOString()}`,
  );

  // ── 1. The alert row itself ──────────────────────────────────────────────
  console.log("\n── SystemAlert: SCHEDULED_SHELLS_ABANDONED ─────────────────");
  const alerts = await prisma.systemAlert.findMany({
    where: { code: "SCHEDULED_SHELLS_ABANDONED" },
    orderBy: { lastSeenAt: "desc" },
    take: 10,
  });
  if (alerts.length === 0) console.log("  (no rows)");
  for (const a of alerts) {
    const ctx = (a.context ?? {}) as Record<string, unknown>;
    console.log(
      `  id=${a.id} resolvedAt=${a.resolvedAt?.toISOString() ?? "OPEN"} ` +
        `reopenCount=${a.reopenCount} severity=${a.severity} ` +
        `occurrences=${a.occurrenceCount}`,
    );
    console.log(
      `    firstSeenAt=${a.firstSeenAt.toISOString()} lastSeenAt=${a.lastSeenAt.toISOString()}`,
    );
    console.log(
      `    context.count=${String(ctx.count)} ` +
        `context.setFingerprint=${String(ctx.setFingerprint).slice(0, 16)}… ` +
        `sampleIds=${Array.isArray(ctx.sampleIds) ? (ctx.sampleIds as string[]).length : "—"}`,
    );
    // Occurrences per day since first seen — the number that separates
    // "suppression is working, this is the 24h heartbeat" (≈1/day) from
    // "suppression is not engaging" (≈1 per cron tick).
    const days = Math.max(
      1 / 24,
      (a.lastSeenAt.getTime() - a.firstSeenAt.getTime()) / 86_400_000,
    );
    console.log(
      `    → ${(a.occurrenceCount / days).toFixed(1)} occurrence(s)/day AVERAGED over ${days.toFixed(1)}d ` +
        `(an average is NOT the current cadence — see the ring buffer below)`,
    );
    // The DECISIVE measurement. The lifetime average mixes in whatever the
    // cadence was BEFORE #783's suppression shipped (2026-07-11), so it cannot
    // distinguish "suppression works and 2,400 of these are legacy" from
    // "suppression never engaged". The last 5 occurrence timestamps can:
    // ~24h apart = the heartbeat is the only re-alert; minutes apart = the
    // suppression is not engaging.
    const ring = Array.isArray(a.recentOccurrences)
      ? (a.recentOccurrences as unknown[])
      : [];
    console.log(`    recentOccurrences (ring buffer, newest last): ${ring.length}`);
    const stamps: number[] = [];
    for (const entry of ring) {
      const at =
        entry && typeof entry === "object" && "at" in entry
          ? String((entry as Record<string, unknown>).at)
          : String(entry);
      const t = Date.parse(at);
      if (Number.isFinite(t)) stamps.push(t);
      console.log(`      ${at}`);
    }
    stamps.sort((x, y) => x - y);
    for (let i = 1; i < stamps.length; i++) {
      const gapMin = (stamps[i] - stamps[i - 1]) / 60_000;
      console.log(
        `      gap ${i}: ${gapMin.toFixed(1)} min` +
          (gapMin > 20 * 60 ? "   (≈heartbeat — suppression IS engaging)" : "   (<< suppression NOT engaging)"),
      );
    }
  }

  // ── 2. The rows the cron's predicate matches ─────────────────────────────
  // The cron's abandoned bucket is `scheduledAt <= now - OVERDUE_GRACE_MS`
  // (2 minutes) with NO lower floor — NOT the 7-day MAX_OVERDUE_MS, which only
  // bounds the *recoverable* window. Passing minAgeMs = OVERDUE_GRACE_MS
  // reproduces it exactly; using 7d here (an easy mistake) under-reports.
  const cronWhere = buildAbandonedShellWhere(now, OVERDUE_GRACE_MS);
  const rows = await prisma.scheduledPost.findMany({
    where: cronWhere,
    orderBy: { scheduledAt: "asc" },
    select: {
      id: true,
      userId: true,
      scheduledAt: true,
      createdAt: true,
      updatedAt: true,
      status: true,
      videoId: true,
      description: true,
      creativePhase: true,
      publishJobId: true,
      editorState: true,
      editTask: { select: { id: true } },
      filledFromDriveAt: true,
      reviewPublicId: true,
      manualPostUrls: true,
      hashtags: true,
      firstComment: true,
      sortOrder: true,
      vaGridManaged: true,
      transcript: true,
      _count: { select: { targets: true, logs: true, comments: true } },
      user: { select: { email: true } },
    },
  });

  console.log(
    `\n── rows matching the cron's abandoned predicate: ${rows.length} ` +
      `(scheduledAt <= now-${OVERDUE_GRACE_MS / 1000}s, any age, nothing elided) ──`,
  );
  for (const r of rows) {
    const which =
      r.videoId === null && r._count.targets === 0
        ? "no video AND no targets"
        : r.videoId === null
          ? "no video (HAS targets)"
          : "no targets (HAS video)";
    console.log(`\n  ${r.id}   [${which}]`);
    console.log(
      `    user=${r.user?.email ?? r.userId}  status=${r.status}  phase=${r.creativePhase}`,
    );
    console.log(
      `    scheduledAt=${r.scheduledAt.toISOString()} (${ageDays(r.scheduledAt, now)}d overdue)`,
    );
    console.log(
      `    createdAt=${r.createdAt.toISOString()} (${ageDays(r.createdAt, now)}d old)  ` +
        `updatedAt=${r.updatedAt.toISOString()} (${ageDays(r.updatedAt, now)}d ago)`,
    );
    console.log(
      `    description=${JSON.stringify((r.description ?? "").slice(0, 80))}` +
        `  len=${(r.description ?? "").length}`,
    );
    // Fields the predicate does NOT look at. If any of these are populated the
    // row is not an empty partial-create, and "abandoned" is the wrong word
    // even if the row is genuinely stuck.
    console.log(
      `    NOT-CHECKED-BY-PREDICATE: publishJobId=${r.publishJobId ?? "—"} ` +
        `editorState=${r.editorState} editTask=${r.editTask ? "yes" : "—"} ` +
        `filledFromDrive=${r.filledFromDriveAt?.toISOString() ?? "—"} ` +
        `reviewLink=${r.reviewPublicId ? "minted" : "—"} ` +
        `manualPostUrls=${r.manualPostUrls ? "set" : "—"} ` +
        `hashtags=${r.hashtags ? "set" : "—"} firstComment=${r.firstComment ? "set" : "—"} ` +
        `transcript=${r.transcript ? "set" : "—"} vaGridManaged=${r.vaGridManaged} ` +
        `sortOrder=${r.sortOrder}`,
    );
    console.log(
      `    counts: targets=${r._count.targets} logs=${r._count.logs} comments=${r._count.comments}`,
    );
    const logs = await prisma.postLog.findMany({
      where: { scheduledPostId: r.id },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { createdAt: true, level: true, message: true },
    });
    for (const l of logs) {
      console.log(
        `      log ${l.createdAt.toISOString()} ${l.level}: ${l.message.slice(0, 140)}`,
      );
    }
    if (logs.length === 0) console.log("      (no PostLog rows at all)");
  }

  // ── 3. What the CLEANUP script would touch (7-day floor) ─────────────────
  const cleanupCount = await prisma.scheduledPost.count({
    where: buildAbandonedShellWhere(now, 7 * 86_400_000),
  });
  console.log(
    `\n── scripts/cleanup-abandoned-shells.ts would match ${cleanupCount} row(s) ` +
      `at its default 7d floor ──`,
  );

  console.log("\n[diagnose-abandoned-shells] done — 0 rows written.\n");
}

main()
  .catch((err) => {
    console.error("[diagnose-abandoned-shells] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
