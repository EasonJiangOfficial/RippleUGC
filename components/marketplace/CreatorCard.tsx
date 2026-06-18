/**
 * A single creator card in the public directory grid. Presentational + pure
 * (no client hooks) so it renders from both the SSR shell and the client island.
 * Links to /creators/[slug]. Dark editorial styling to match the profile page.
 */
import Link from "next/link";
import { fmtCompact } from "@/components/leaderboard/shared";
import { PlatformGlyph } from "./PlatformGlyph";
import type { MarketplaceDirectoryCard } from "@/lib/marketplace/types";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function CreatorCard({ creator }: { creator: MarketplaceDirectoryCard }) {
  return (
    <Link
      href={`/creators/${creator.slug}`}
      className="group flex flex-col rounded-2xl border border-zinc-800 bg-zinc-900/40 p-5 transition hover:border-zinc-600 hover:bg-zinc-900/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
    >
      <div className="flex items-center gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-800 text-sm font-medium text-zinc-300 ring-1 ring-zinc-700">
          {creator.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={creator.avatarUrl}
              alt={creator.displayName}
              loading="lazy"
              className="h-full w-full object-cover"
            />
          ) : (
            initials(creator.displayName)
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-display text-lg text-white">
            {creator.displayName}
          </h3>
          {creator.platforms.length > 0 && (
            <div className="mt-0.5 flex items-center gap-1.5 text-zinc-500">
              {creator.platforms.map((p) => (
                <PlatformGlyph key={p} platform={p} className="h-3.5 w-3.5" />
              ))}
            </div>
          )}
        </div>
      </div>

      {creator.headline && (
        <p className="mt-3 line-clamp-2 text-sm text-zinc-400">
          {creator.headline}
        </p>
      )}

      {creator.tags.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {creator.tags.slice(0, 3).map((tag) => (
            <li
              key={tag}
              className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-0.5 text-xs text-zinc-500"
            >
              {tag}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex items-center gap-5 border-t border-zinc-800/70 pt-4">
        <Metric label="views" value={creator.totalViews} />
        <Metric label="followers" value={creator.followers} />
        <Metric label="videos" value={creator.videoCount} />
      </div>
    </Link>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col">
      <span className="font-mono text-base tabular-nums text-zinc-200">
        {fmtCompact(value)}
      </span>
      <span className="text-[11px] uppercase tracking-wide text-zinc-600">
        {label}
      </span>
    </div>
  );
}
