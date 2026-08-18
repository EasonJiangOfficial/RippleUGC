/**
 * CreatorRankBadge — the ONE rank badge both creator rosters render.
 *
 * The rank a creator holds in the org's canonical program ordering
 * (lib/org/creator-sort.ts `rankByCanonicalOrder`: total views desc, ties on
 * videos then earlier join date). Medals for the top three, a numbered pill
 * after that.
 *
 * Extracted from the retired components/brand/BrandCreatorsLeaderboard's private
 * `RankBadge`, which was the only rank affordance in the app: the brand roster
 * showed a creator their standing and the community roster did not, even though
 * both rosters order by exactly the same rule. Rank is not money, so it is not
 * one of the (CR-8) brand-only exceptions — it belongs on both sides. Server
 * behaviour is untouched; this is presentation only.
 *
 * Presentational and client-safe: no hooks, no fetches, no imports beyond
 * React's implicit runtime.
 */
export function CreatorRankBadge({ rank }: { rank: number }) {
  if (rank === 1)
    return (
      <span className="text-lg" title="1st" role="img" aria-label="rank 1">
        🥇
      </span>
    );
  if (rank === 2)
    return (
      <span className="text-lg" title="2nd" role="img" aria-label="rank 2">
        🥈
      </span>
    );
  if (rank === 3)
    return (
      <span className="text-lg" title="3rd" role="img" aria-label="rank 3">
        🥉
      </span>
    );
  return (
    <span className="inline-flex h-7 w-7 items-center justify-center rounded-full surface-secondary text-xs font-bold text-themed-muted">
      {rank}
    </span>
  );
}
