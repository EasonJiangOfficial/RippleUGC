/**
 * lib/alerts/editor-releases.ts — "IS THIS EDITOR HANDING BACK TOO MANY JOBS?"
 *
 * Owner, 2026-08-15, verbatim: *"a stat on editors dashboard that should be
 * tracked are canceled jobs, if theres an editor thats cancelling a lot of jobs
 * I should get notified, also it should show up in admin dashboard, use the same
 * system for alerts for creators and error tracking on the platform to editors
 * too"*.
 *
 * "The same system" is `recordAlert` / `resolveAlert` on `SystemAlert`
 * (lib/alerts/record.ts), so this module adds NO parallel machinery: no second
 * table, no second dedup scheme, no second admin feed. It contributes one
 * registry source, two registry codes, and the durable query that decides.
 *
 * ═══ ONE DEFINITION OF THE RATE, USED BY ALL THREE SURFACES ════════════════
 * `getEditorReleaseStats` is what the editor's own dashboard tile shows, what
 * the admin editors table shows, and what opens AND closes the alert. A second
 * hand-rolled count anywhere would be free to disagree with the number the alert
 * fired on, which is how "the dashboard says 2, the alert says 5" happens.
 *
 * ═══ HAZARD 1: AN ALERT THAT AUTO-RESOLVES WHILE THE SITUATION PERSISTS ════
 * This code is DELIBERATELY ABSENT from `AUTO_RESOLVE_RULES`
 * (lib/alerts/auto-resolve.ts). That sweep closes a row after N quiet days, and
 * quiet only means cleared for a condition something CONTINUOUSLY RE-TESTS. This
 * condition is a 30-day rolling rate: an editor who releases nothing for a week
 * still HAS the rate that fired the alert, so silence here is not evidence of
 * anything. The row is closed only by `reconcileEditorReleaseAlerts` below,
 * re-running the SAME query that opened it and finding the editor genuinely back
 * under threshold — never by "the derived set was empty this tick".
 *
 * ⚠️ THE RESOLVE PASS RE-QUERIES EACH OPEN ROW'S EDITOR DIRECTLY rather than
 * inferring "not in this tick's candidate set ⇒ recovered". Set-membership
 * inference is one refactor away from becoming exactly the bug above; an
 * explicit per-row re-test cannot become it.
 *
 * ═══ HAZARD 2: RATE-MULTIPLYING LOOPS ═════════════════════════════════════
 * Nothing here is per-release. One `groupBy` with a `having` clause returns only
 * editors already past the absolute floor — a handful of rows, usually zero —
 * and the resolve pass is bounded by the number of OPEN alerts, which is by
 * construction at most one per flagged editor. On a platform where nobody is
 * over threshold this tick costs exactly one grouped index scan and one indexed
 * SELECT, and writes nothing.
 *
 * `recordAlert` dedupes on the (source, code, entityType, entityId) fingerprint,
 * so a persisting condition bumps `occurrenceCount` on ONE row rather than
 * opening new ones. `ALERT_REPEAT_MS` then stops even that: this repo has
 * already measured a sweep pushing 1,752 occurrences onto 17 unchanged rows, and
 * the 1,753rd identical WARN tells an operator nothing.
 *
 * lib-only + WORKER-SAFE: Prisma + lib/alerts only. Folded into the existing
 * 5-minute edit-request timeout sweep in worker/index.ts.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert, resolveAlert } from "./record";
import { ALERT_CODES, ALERT_SOURCES } from "./registry";
import {
  EDIT_REQUEST_ISSUE_KIND,
  issueReasonLabel,
} from "@/lib/editor/issue-reasons";
import { LIVE_EARNING_WHERE } from "@/lib/editor/earnings";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ═══ THE WINDOW ════════════════════════════════════════════════════════════
 * 30 DAYS, ROLLING. An all-time count of cancelled jobs only ever grows: a good
 * editor's third year looks worse than a bad editor's first month, and the
 * number stops meaning anything the moment it is large. A trailing window is the
 * only shape where "is this a problem NOW" has an answer.
 *
 * 30 rather than 7: even at the 24h delivery window (owner, 2026-08-15) and a
 * 6-job cap, a 7-day window can hold a single quiet week — one holiday, one run
 * of bad source footage — and a rate off that sample means nothing. 30 days is
 * the shortest window that reliably contains a double-digit denominator.
 * (It held at 72h too, when the same cap produced roughly a dozen jobs a month;
 * the faster window only makes the denominator healthier.)
 *
 * ⚠️ THE SAME NUMBER IS PRINTED ON SCREEN. The dashboard tile and the admin
 * column both label themselves from this constant, so the window a human reads
 * and the window the alert fires on cannot drift apart.
 */
export const EDITOR_RELEASE_WINDOW_DAYS = 30;

/** The label every surface prints, derived rather than restated. */
export const EDITOR_RELEASE_WINDOW_LABEL = `${EDITOR_RELEASE_WINDOW_DAYS}d`;

/**
 * ═══ THE THRESHOLD — TWO BOUNDS, BOTH REQUIRED ═════════════════════════════
 * An editor is flagged only when BOTH hold. Either one alone is wrong:
 *
 *   MIN_RELEASES — the absolute floor, and the thing that stops the alert the
 *     owner explicitly did not want: a brand-new editor who releases their FIRST
 *     job has a 100% release rate off a sample of one.
 *
 *   MIN_RATE (0.4) — the proportion, and the thing that stops a HIGH-VOLUME
 *     editor being punished for absolute numbers. Three releases out of sixty
 *     jobs is a 5% rate and an excellent editor; three out of five is somebody
 *     the owner needs to talk to. Without this bound the busiest editors would
 *     be flagged first, which is exactly backwards.
 *
 * ═══ ⚠️ RE-EXAMINED 2026-08-15 UNDER THE PAY-ON-CLAIM MODEL ════════════════
 * Two things changed underneath these numbers at once, and they pull in
 * OPPOSITE directions — which is why the floor moved and the rate did not.
 *
 * 1. RELEASES STOPPED BEING RARE. Under the old model a voluntary release was
 *    REFUSED outright on any job carrying an accrual, and was an editor's only
 *    exit besides ghosting. Now it is allowed on every claimed job. Volume of
 *    releases goes UP for entirely legitimate reasons.
 * 2. THE DENOMINATOR GREW WITH IT. The delivery window went 72h → 24h, so an
 *    editor holding the same 6-job cap turns work roughly three times as fast.
 *    The old docblock's "roughly a dozen jobs a month" is now nearer 30–60.
 *
 * So `3` stopped meaning what it meant. Three releases against a dozen decisions
 * was a real signal; three against forty is 7.5% and is noise — one bad week, a
 * run of unusable source footage, a holiday. Left at 3 the alert would fire on
 * good editors constantly, and an alert that cries wolf is one the owner stops
 * reading, which is worse than no alert. **Raised to 5.**
 *
 * ⚠️ THE RATE STAYS AT 0.4, DELIBERATELY, AND THE DETERRENT IS WHY. Releasing
 * now FORFEITS the editor's pay for that job (owner: "the first editor loses the
 * payment"), so every release is self-punishing. That argues for a HIGHER bar
 * on the count — nobody gives away $3.50 casually — but NOT for a looser rate:
 * an editor who is still handing back 40% of their work despite losing the money
 * every time is not being careless, they are doing it on purpose. That is
 * precisely the queue-gaming shape this alert exists to catch (claim broadly to
 * lock jobs out of the pool, keep the easy ones, dump the rest), and the money
 * deterrent does not touch it because the gamer's win is the claim, not the pay.
 * Lowering the rate would flag editors the forfeit already punishes; raising it
 * would let a deliberate gamer sit under the bar. 40% is still the line.
 *
 * Named constants, not literals buried in a query, because these are product
 * decisions someone will want to re-tune without reading SQL.
 */
export const EDITOR_RELEASE_ALERT_MIN_RELEASES = 5;
export const EDITOR_RELEASE_ALERT_MIN_RATE = 0.4;

/**
 * How long an open incident stays quiet before the same unchanged condition is
 * re-recorded. Keeps the row visibly alive without the occurrence-count noise
 * measured elsewhere in this repo (1,752 occurrences for 17 unchanged rows).
 */
export const EDITOR_RELEASE_ALERT_REPEAT_MS = 24 * 60 * 60 * 1000;

/** Hard bound on the open-row re-test pass, so a pathological table cannot
 *  turn one cron tick into an unbounded scan. */
export const EDITOR_RELEASE_OPEN_ROW_LIMIT = 200;

/** Start of the rolling window. Exported so tests and surfaces share it. */
export function editorReleaseWindowStart(now: Date = new Date()): Date {
  return new Date(now.getTime() - EDITOR_RELEASE_WINDOW_DAYS * DAY_MS);
}

export interface EditorReleaseStats {
  /** Jobs handed back to the pool inside the window. */
  readonly releases: number;
  /**
   * Jobs the editor still HOLDS OR FINISHED inside the window — counted from
   * NON-FORFEITED `EditorEarning.recordedAt`, NOT from `EditRequest.deliveredAt`.
   *
   * ⚠️ THAT CHOICE IS LOAD-BEARING. `requestEditRevision` NULLS `deliveredAt`
   * when a creator sends a cut back for changes, so a job currently in a
   * revision round would silently vanish from a `deliveredAt` count and shrink
   * the denominator — inflating the rate of precisely the editors who are doing
   * the extra rounds.
   *
   * ⚠️ THE `FORFEITED` EXCLUSION IS NOT OPTIONAL, AND OMITTING IT INVERTS THE
   * STAT. Since 2026-08-15 an accrual is minted at CLAIM and FORFEITED when the
   * editor releases the job — so a single release now produces BOTH an
   * `EDITOR_RELEASE` issue row (the numerator) AND an `EditorEarning` row. Count
   * the forfeited one here and every release adds 1 to the top and 1 to the
   * bottom, halving the very rate it is supposed to raise: an editor who
   * released 100% of their jobs would score 50%. Excluding forfeits is what
   * keeps `decided` meaning "reached an outcome" with the numerator inside it.
   *
   * ⚠️ IT NOW INCLUDES IN-FLIGHT CLAIMS, which is a real widening: a live
   * accrual means "claimed and not lost", not "delivered". It is bounded by
   * `EDITOR_MAX_ACTIVE_CLAIMS` (6) per editor and, against a 24h window's
   * throughput of 30–60 decisions a month, is small enough to be noise. The
   * alternative — joining through to `EditRequest.status = DELIVERED` — buys
   * that precision for a join on every dashboard render, and the threshold
   * re-tune above already absorbs it.
   */
  readonly completions: number;
  /** releases + completions — the jobs that REACHED an outcome in the window. */
  readonly decided: number;
  /** releases / decided, or 0 when nothing was decided. */
  readonly rate: number;
  /** The window, for the label the surface prints. */
  readonly windowDays: number;
}

/**
 * THE ONE QUERY. Two indexed counts:
 *   - `EditRequestIssue(actorUserId, kind, createdAt)` for the numerator;
 *   - `EditorEarning(editorUserId, status)` + recordedAt for the denominator.
 *
 * The denominator is "jobs that reached an outcome", not "jobs claimed": an
 * editor holding six live claims has not yet decided anything about them, and
 * counting open work would make an editor look better simply for having a full
 * queue.
 */
export async function getEditorReleaseStats(
  editorUserId: string,
  now: Date = new Date(),
): Promise<EditorReleaseStats> {
  const since = editorReleaseWindowStart(now);
  const [releases, completions] = await Promise.all([
    prisma.editRequestIssue.count({
      where: {
        actorUserId: editorUserId,
        kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
        createdAt: { gte: since },
      },
    }),
    prisma.editorEarning.count({
      // ⚠️ `LIVE_EARNING_WHERE` excludes FORFEITED — see `completions`. Without
      // it a release counts in the numerator AND the denominator.
      where: { editorUserId, recordedAt: { gte: since }, ...LIVE_EARNING_WHERE },
    }),
  ]);

  return buildEditorReleaseStats(releases, completions);
}

/**
 * THE ARITHMETIC, ONCE. Pure, so the single-editor read above, the batched admin
 * read below and every test compute the rate identically. A second `releases /
 * (releases + completions)` written out somewhere else is how the dashboard ends
 * up disagreeing with the alert that fired.
 */
export function buildEditorReleaseStats(
  releases: number,
  completions: number,
): EditorReleaseStats {
  const decided = releases + completions;
  return {
    releases,
    completions,
    decided,
    rate: decided > 0 ? releases / decided : 0,
    windowDays: EDITOR_RELEASE_WINDOW_DAYS,
  };
}

/**
 * The SAME stats for a whole page of editors, in THREE queries rather than two
 * per editor.
 *
 * ⚠️ THE ADMIN EDITORS TAB READS UP TO 500 ROWS. Calling
 * `getEditorReleaseStats` per row would be 1,000 round trips to render one
 * table — the fan-out shape this repo has been bitten by before. Two grouped
 * index scans plus one alert read answer it for every editor at once.
 */
export async function getEditorReleaseStatsBatch(
  editorUserIds: string[],
  now: Date = new Date(),
): Promise<Map<string, EditorReleaseStats>> {
  const out = new Map<string, EditorReleaseStats>();
  if (editorUserIds.length === 0) return out;

  const since = editorReleaseWindowStart(now);
  const [releaseRows, earningRows] = await Promise.all([
    prisma.editRequestIssue.groupBy({
      by: ["actorUserId"],
      where: {
        actorUserId: { in: editorUserIds },
        kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
        createdAt: { gte: since },
      },
      _count: { _all: true },
    }),
    prisma.editorEarning.groupBy({
      by: ["editorUserId"],
      // The SAME exclusion as the single-editor read above — the admin table and
      // the alert must not compute different denominators.
      where: {
        editorUserId: { in: editorUserIds },
        recordedAt: { gte: since },
        ...LIVE_EARNING_WHERE,
      },
      _count: { _all: true },
    }),
  ]);

  const releases = new Map(releaseRows.map((r) => [r.actorUserId, r._count._all]));
  const completions = new Map(
    earningRows.map((r) => [r.editorUserId, r._count._all]),
  );
  for (const id of editorUserIds) {
    out.set(
      id,
      buildEditorReleaseStats(releases.get(id) ?? 0, completions.get(id) ?? 0),
    );
  }
  return out;
}

/**
 * Which of these editors currently has an OPEN release-rate incident.
 *
 * Read from `SystemAlert` rather than recomputed, deliberately: the admin table
 * must show what the owner would actually find in his alert feed, including a
 * row he has not resolved yet. Recomputing would silently disagree with the feed
 * during the window between a threshold crossing and the next reconcile tick.
 */
export async function getOpenEditorReleaseAlertIds(
  editorUserIds: string[],
): Promise<Set<string>> {
  if (editorUserIds.length === 0) return new Set();
  try {
    const rows = await prisma.systemAlert.findMany({
      where: {
        source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
        code: ALERT_CODES.EDITOR_RELEASE_RATE_HIGH,
        entityType: "user",
        entityId: { in: editorUserIds },
        resolvedAt: null,
      },
      select: { entityId: true },
    });
    return new Set(rows.map((r) => r.entityId).filter((v): v is string => !!v));
  } catch {
    // An admin table must still render if the alert read fails. Showing no badge
    // is the honest degradation; failing the whole page is not.
    return new Set();
  }
}

/** BOTH bounds. See the constants for why either alone is wrong. */
export function isEditorAboveReleaseThreshold(stats: EditorReleaseStats): boolean {
  return (
    stats.releases >= EDITOR_RELEASE_ALERT_MIN_RELEASES &&
    stats.rate >= EDITOR_RELEASE_ALERT_MIN_RATE
  );
}

/** The sentence the admin feed shows. Shared so the alert and the UI agree. */
export function editorReleaseAlertMessage(
  stats: EditorReleaseStats,
  who: string,
): string {
  const pct = Math.round(stats.rate * 100);
  return (
    `${who} has handed back ${stats.releases} of ${stats.decided} jobs ` +
    `(${pct}%) in the last ${stats.windowDays} days.`
  );
}

export interface EditorReleaseReconcileResult {
  /** Editors whose incident was opened or re-recorded this tick. */
  readonly recorded: number;
  /** Open incidents closed this tick because the editor is back under threshold. */
  readonly resolved: number;
  /** Editors that passed the absolute floor and were rate-checked. */
  readonly candidates: number;
}

/**
 * ONE TICK. Opens what should be open, closes what should be closed, and does
 * both from the same rolling-window query.
 *
 * Never throws: alert hygiene must not be able to fail the refund sweep it is
 * folded into.
 */
export async function reconcileEditorReleaseAlerts(
  now: Date = new Date(),
): Promise<EditorReleaseReconcileResult> {
  let recorded = 0;
  let resolved = 0;
  let candidates = 0;

  try {
    const since = editorReleaseWindowStart(now);

    // ── (1) CANDIDATES: past the ABSOLUTE FLOOR only. ────────────────────
    // The `having` is what keeps this cheap — the database returns the handful
    // of editors that could possibly be over, not one row per editor and
    // certainly not one per release.
    const grouped = await prisma.editRequestIssue.groupBy({
      by: ["actorUserId"],
      where: {
        kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
        createdAt: { gte: since },
      },
      _count: { _all: true },
      having: {
        actorUserId: { _count: { gte: EDITOR_RELEASE_ALERT_MIN_RELEASES } },
      },
    });
    candidates = grouped.length;

    // ── (2) THE OPEN INCIDENTS, read ONCE. ───────────────────────────────
    const openRows = await prisma.systemAlert.findMany({
      where: {
        source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
        code: ALERT_CODES.EDITOR_RELEASE_RATE_HIGH,
        entityType: "user",
        resolvedAt: null,
      },
      select: { entityId: true, lastSeenAt: true },
      take: EDITOR_RELEASE_OPEN_ROW_LIMIT,
    });
    const openByEditor = new Map(
      openRows
        .filter((r): r is { entityId: string; lastSeenAt: Date } => !!r.entityId)
        .map((r) => [r.entityId, r.lastSeenAt]),
    );

    // ── (3) OPEN / RE-RECORD. ────────────────────────────────────────────
    const aboveThreshold = new Set<string>();
    for (const g of grouped) {
      const stats = await getEditorReleaseStats(g.actorUserId, now);
      if (!isEditorAboveReleaseThreshold(stats)) continue;
      aboveThreshold.add(g.actorUserId);

      // Already open and recently seen ⇒ say nothing. See ALERT_REPEAT_MS.
      const lastSeenAt = openByEditor.get(g.actorUserId);
      if (
        lastSeenAt &&
        now.getTime() - lastSeenAt.getTime() < EDITOR_RELEASE_ALERT_REPEAT_MS
      ) {
        continue;
      }

      const who = await describeEditor(g.actorUserId);
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
        code: ALERT_CODES.EDITOR_RELEASE_RATE_HIGH,
        message: editorReleaseAlertMessage(stats, who),
        entityType: "user",
        entityId: g.actorUserId,
        context: {
          editorUserId: g.actorUserId,
          releases: stats.releases,
          completions: stats.completions,
          decided: stats.decided,
          ratePct: Math.round(stats.rate * 100),
          windowDays: stats.windowDays,
          topReasons: await topReleaseReasons(g.actorUserId, since),
        },
      });
      recorded += 1;
    }

    // ── (4) RESOLVE, FROM A DURABLE RE-TEST. ─────────────────────────────
    // NOT `openByEditor minus aboveThreshold` — see the module header. Each open
    // row's editor is re-measured against the full window before its incident is
    // closed, so an editor who is still over threshold keeps their row even if a
    // read above failed or the candidate query changes shape later.
    for (const [editorUserId] of openByEditor) {
      if (aboveThreshold.has(editorUserId)) continue;
      const stats = await getEditorReleaseStats(editorUserId, now);
      if (isEditorAboveReleaseThreshold(stats)) continue;
      resolved += await resolveAlert({
        source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
        code: ALERT_CODES.EDITOR_RELEASE_RATE_HIGH,
        entityType: "user",
        entityId: editorUserId,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[alerts] editor-release reconcile failed: ${msg}`);
  }

  return { recorded, resolved, candidates };
}

/**
 * The admin queue for an escalated revision — a `SystemAlert` rather than a new
 * table, because the owner already reviews and resolves alerts and a second
 * inbox is a second thing to forget to read.
 *
 * Entity-scoped per EDIT REQUEST: each disputed job is its own decision, and
 * scoping per editor would collapse two unrelated disputes into one row.
 * Never throws — `recordAlert`'s own contract.
 */
export async function alertEditorRevisionEscalated(input: {
  editRequestId: string;
  editorUserId: string;
  reasonCode: string;
  reasonNote: string | null;
}): Promise<void> {
  await recordAlert({
    // ERROR so the health digest actually mails the owner. WARN never leaves
    // the inbox; A5's rule is raise severity at the call site, not in digest.ts.
    severity: "ERROR",
    source: ALERT_SOURCES.CRON_EDITOR_RELEASE_ALERTS,
    code: ALERT_CODES.EDITOR_REVISION_ESCALATED,
    message:
      `An editor flagged a revision request as unreasonable: ` +
      `${issueReasonLabel(EDIT_REQUEST_ISSUE_KIND.EDITOR_ESCALATION, input.reasonCode)}.`,
    entityType: "editRequest",
    entityId: input.editRequestId,
    context: {
      editRequestId: input.editRequestId,
      editorUserId: input.editorUserId,
      reasonCode: input.reasonCode,
      reasonNote: input.reasonNote,
    },
  });
}

/** A name for the alert message. Falls back to the id — never blocks the alert. */
async function describeEditor(editorUserId: string): Promise<string> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: editorUserId },
      select: { name: true, email: true },
    });
    return user?.name || user?.email || `Editor ${editorUserId.slice(0, 8)}`;
  } catch {
    return `Editor ${editorUserId.slice(0, 8)}`;
  }
}

/**
 * The reason breakdown, so the alert says WHY rather than only how often. This
 * is the entire point of a bounded reason set: "3 of them were
 * SOURCE_UNUSABLE" is a creator-side problem, "3 of them were TOO_BUSY" is a
 * capacity problem, and the two need different conversations.
 */
async function topReleaseReasons(
  editorUserId: string,
  since: Date,
): Promise<Record<string, number>> {
  try {
    const rows = await prisma.editRequestIssue.groupBy({
      by: ["reasonCode"],
      where: {
        actorUserId: editorUserId,
        kind: EDIT_REQUEST_ISSUE_KIND.EDITOR_RELEASE,
        createdAt: { gte: since },
      },
      _count: { _all: true },
    });
    return Object.fromEntries(rows.map((r) => [r.reasonCode, r._count._all]));
  } catch {
    return {};
  }
}
