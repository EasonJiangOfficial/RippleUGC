/**
 * A single creator card in the public directory grid. Presentational + pure
 * (no client hooks) so it renders from both the SSR shell and the client island.
 * Links to /creators/[slug]. LIGHT editorial styling to match the landing/app.
 *
 * An optional Save (bookmark) toggle overlays the top-right corner when an
 * `onToggleSave` handler is supplied (the client island wires it; the SSR shell
 * omits it). The toggle is a sibling of — not nested inside — the card's anchor
 * (a <button> may not live inside an <a>), so it never hijacks the card click.
 */
import Link from "next/link";
import { Bookmark, BookmarkCheck } from "lucide-react";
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

interface CreatorCardProps {
  creator: MarketplaceDirectoryCard;
  /** When set, an active "Saved" bookmark (vs. an outline "Save") is shown. */
  saved?: boolean;
  /** When provided, renders the Save toggle. Omitted on the SSR shell. */
  onToggleSave?: (slug: string, nextSaved: boolean) => void;
}

export function CreatorCard({ creator, saved, onToggleSave }: CreatorCardProps) {
  return (
    <div className="relative">
      <Link
        href={`/creators/${creator.slug}`}
        className="group flex flex-col rounded-2xl border border-gray-200 bg-white p-5 transition hover:border-gray-300 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-gray-100 text-sm font-medium text-gray-500 ring-1 ring-gray-200">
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
            <h3 className="truncate font-display text-lg text-gray-900">
              {creator.displayName}
            </h3>
            {creator.platforms.length > 0 && (
              <div className="mt-0.5 flex items-center gap-1.5 text-gray-400">
                {creator.platforms.map((p) => (
                  <PlatformGlyph key={p} platform={p} className="h-3.5 w-3.5" />
                ))}
              </div>
            )}
          </div>
        </div>

        {creator.headline && (
          <p className="mt-3 line-clamp-2 text-sm text-gray-600">
            {creator.headline}
          </p>
        )}

        {creator.tags.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {creator.tags.slice(0, 3).map((tag) => (
              <li
                key={tag}
                className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-0.5 text-xs text-gray-500"
              >
                {tag}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex items-center gap-5 border-t border-gray-100 pt-4">
          <Metric label="views" value={creator.totalViews} />
          <Metric label="followers" value={creator.followers} />
          <Metric label="videos" value={creator.videoCount} />
        </div>
      </Link>

      {onToggleSave && (
        <button
          type="button"
          onClick={() => onToggleSave(creator.slug, !saved)}
          aria-pressed={!!saved}
          aria-label={saved ? "Remove from shortlist" : "Save to shortlist"}
          title={saved ? "Saved — click to remove" : "Save creator"}
          className={`absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-full border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 ${
            saved
              ? "border-gray-900 bg-gray-900 text-white"
              : "border-gray-200 bg-white text-gray-500 hover:border-gray-400 hover:text-gray-900"
          }`}
        >
          {saved ? (
            <BookmarkCheck className="h-4 w-4" />
          ) : (
            <Bookmark className="h-4 w-4" />
          )}
        </button>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col">
      <span className="font-mono text-base tabular-nums text-gray-900">
        {fmtCompact(value)}
      </span>
      <span className="text-[11px] uppercase tracking-wide text-gray-400">
        {label}
      </span>
    </div>
  );
}
