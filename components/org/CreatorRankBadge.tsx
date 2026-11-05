/**
 * CreatorRankBadge — the ONE rank badge both creator rosters render.
 *
 * The rank a creator holds in the org's canonical program ordering
 * (lib/org/creator-sort.ts `rankByCanonicalOrder`: total views desc, ties on
 * videos then earlier join date).
 *
 * Extracted from the retired components/brand/BrandCreatorsLeaderboard's private
 * `RankBadge`, which was the only rank affordance in the app: the brand roster
 * showed a creator their standing and the community roster did not, even though
 * both rosters order by exactly the same rule. Rank is not money, so it is not
 * one of the (CR-8) brand-only exceptions — it belongs on both sides. Server
 * behaviour is untouched; this is presentation only.
 *
 * V2.1 (Signal · Grid · Klein): the medal EMOJIS are gone. Every figure in this
 * system is a tabular numeral (Inter, never mono), and three emoji glyphs render at three
 * different metrics on three different platforms — the podium is marked
 * STRUCTURALLY instead: the top three take the Klein fill (with the lifted
 * border Night needs, since that fill measures only 1.86:1 against the dark
 * ground), everyone else a hairline plate. The `rank N` aria-labels and the
 * ordinal `title`s are preserved verbatim, so nothing an assistive technology
 * or a test reads has changed.
 *
 * Presentational and client-safe: no hooks, no fetches, no imports beyond
 * React's implicit runtime.
 */
const ORDINAL = ["1st", "2nd", "3rd"] as const;

export function CreatorRankBadge({ rank }: { rank: number }) {
  const podium = rank <= 3;
  return (
    <span
      role="img"
      aria-label={`rank ${rank}`}
      title={podium ? ORDINAL[rank - 1] : `Rank ${rank}`}
      className={`inline-flex h-7 min-w-[28px] shrink-0 items-center justify-center px-1.5 text-mono-data tabular-nums ${
        podium
          ? "border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] font-semibold text-[var(--accent-fill-label)]"
          : "border border-themed text-themed-muted"
      }`}
    >
      {rank}
    </span>
  );
}
