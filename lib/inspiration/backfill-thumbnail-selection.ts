/**
 * Pure selection/resolution logic for the durable-thumbnail BACKFILL
 * (scripts/backfill-mirror-thumbnails.ts). Split out from the script so the
 * decision logic is unit-testable without a database or network — the
 * script itself is a thin DB-walking loop around
 * {@link resolveBackfillThumbnail}.
 *
 * Root cause this closes: `scripts/backfill-thumbnail-mirror.ts` (the
 * existing backfill) only ever calls `mirrorThumbnailToStorage` on the
 * STORED url. If that url already expired before the backfill ran — which is
 * common for TrendingFormatExampleVideo rows the format-discovery worker
 * publishes from an already-stale TrendVideo snapshot — the mirror is a
 * no-op (best-effort, returns the original dead url unchanged) and the row
 * stays permanently blank; only a viewer's request happening to hit
 * heal-on-serve (/api/thumbnail) can ever recover it, per-video, on a
 * best-effort basis. This module adds a HEAL step (reusing the exact
 * strategies `lib/inspiration/heal-thumbnail.ts` already uses for
 * request-time recovery) as a fallback when the direct mirror fails, so the
 * backfill can systematically repair rows whose source has already expired.
 */
import {
  isDurableThumbnailUrl,
  type ThumbnailMirrorResult,
} from "./thumbnail-mirror";

/** The subset of row fields the backfill decision needs — model-agnostic. */
export interface BackfillCandidateRow {
  thumbnailUrl: string | null;
  postUrl: string | null;
  platform: string;
}

export type BackfillPlan =
  | { action: "skip"; reason: "already-durable" }
  | { action: "skip"; reason: "no-thumbnail" }
  | { action: "mirror-then-heal-if-dead"; healable: boolean };

/**
 * Pure decision for one candidate row — no network, no DB. Mirrors the WHERE
 * clause each model's page query should use (thumbnailUrl not null AND not
 * durable), so the query and this stay in lockstep and the decision is
 * testable without a database.
 *
 * `healable` is true only when a fallback heal strategy actually exists for
 * this row — a postUrl AND a platform `lib/inspiration/heal-thumbnail.ts`
 * knows how to recover (Instagram/TikTok oEmbed, or deterministic YouTube
 * reconstruction). A row that fails BOTH the direct mirror and isn't
 * healable is left for the next scheduled scrape/sync to naturally repair
 * (see the script's docstring).
 */
export function planBackfillAction(row: BackfillCandidateRow): BackfillPlan {
  if (!row.thumbnailUrl) return { action: "skip", reason: "no-thumbnail" };
  if (isDurableThumbnailUrl(row.thumbnailUrl)) {
    return { action: "skip", reason: "already-durable" };
  }
  const healable =
    Boolean(row.postUrl) &&
    (row.platform === "INSTAGRAM" ||
      row.platform === "TIKTOK" ||
      row.platform === "YOUTUBE");
  return { action: "mirror-then-heal-if-dead", healable };
}

export type BackfillOutcome =
  | "already-durable"
  | "skipped-no-thumbnail"
  | "mirrored"
  | "healed-and-mirrored"
  | "needs-rescrape";

export interface BackfillResult {
  outcome: BackfillOutcome;
  /** The url to write back to the row, or null when nothing changed. */
  finalUrl: string | null;
}

export interface BackfillDeps {
  /** `mirrorThumbnailToStorage` — best-effort: never throws, reports
   *  `durable: false` (carrying the original url) on failure. Injected so
   *  tests don't hit S3. */
  mirror: (key: string, url: string | null) => Promise<ThumbnailMirrorResult>;
  /** `recoverFreshThumbnailUrl` — the shared heal core. Injected so tests
   *  don't hit IG/TikTok's oEmbed endpoints. */
  recoverFreshUrl: (
    platform: string,
    postUrl: string | null | undefined,
  ) => Promise<string | null>;
}

/**
 * Resolve ONE row to its best available durable thumbnail, or determine that
 * nothing could be done. Idempotent: an already-durable row is a pure
 * no-op — neither `mirror` nor `recoverFreshUrl` is called (no network).
 *
 * Strategy, in order:
 *   1. Mirror the STORED url directly — cheap, and succeeds whenever the
 *      source hasn't expired yet.
 *   2. If that fails (source already dead) and the row is healable, recover
 *      a FRESH url via the shared heal core, then mirror THAT.
 *   3. If both fail, leave the row unchanged — `needs-rescrape`.
 *
 * Never throws: `mirror`/`recoverFreshUrl` are themselves best-effort/fail-
 * open per their own contracts, but this function wraps them in a
 * belt-and-braces try/catch anyway (matching `mirrorThumbnails`'s worker
 * loop in thumbnail-mirror.ts) — an unexpected rejection resolves to
 * `needs-rescrape` rather than aborting the caller's batch loop.
 */
export async function resolveBackfillThumbnail(
  row: BackfillCandidateRow,
  key: string,
  deps: BackfillDeps,
): Promise<BackfillResult> {
  const plan = planBackfillAction(row);
  if (plan.action === "skip") {
    return {
      outcome:
        plan.reason === "already-durable"
          ? "already-durable"
          : "skipped-no-thumbnail",
      finalUrl: null,
    };
  }

  try {
    // `durable` is now reported directly by the mirror, so this no longer has
    // to re-derive success by sniffing the returned url's host.
    const direct = await deps.mirror(key, row.thumbnailUrl);
    if (direct.durable && direct.url) {
      return { outcome: "mirrored", finalUrl: direct.url };
    }

    if (plan.healable) {
      const fresh = await deps.recoverFreshUrl(row.platform, row.postUrl);
      if (fresh) {
        const healedMirror = await deps.mirror(key, fresh);
        if (healedMirror.durable && healedMirror.url) {
          return { outcome: "healed-and-mirrored", finalUrl: healedMirror.url };
        }
      }
    }
  } catch {
    // Belt-and-braces — see docstring. Falls through to needs-rescrape.
  }

  return { outcome: "needs-rescrape", finalUrl: null };
}
