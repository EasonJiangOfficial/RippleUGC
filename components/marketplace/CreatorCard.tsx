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
// Pure module (no "use client") — this card renders from the SSR shell (server),
// so the formatter must come from a non-client boundary or it throws when CALLED.
import { fmtCompact } from "@/components/leaderboard/format";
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
        className="group flex flex-col rounded-2xl surface-card p-5 transition hover:-translate-y-0.5 hover:border-[var(--color-primary)]/40 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl surface-secondary text-sm font-medium text-themed-muted ring-1 ring-[var(--glass-border)]">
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
            <h3 className="truncate text-lg font-bold text-themed">
              {creator.displayName}
            </h3>
            {creator.platforms.length > 0 && (
              <div className="mt-0.5 flex items-center gap-1.5 text-themed-dim">
                {creator.platforms.map((p) => (
                  <PlatformGlyph key={p} platform={p} className="h-3.5 w-3.5" />
                ))}
              </div>
            )}
          </div>
        </div>

        {creator.headline && (
          <p className="mt-3 line-clamp-2 text-sm text-themed-muted">
            {creator.headline}
          </p>
        )}

        {creator.tags.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {creator.tags.slice(0, 3).map((tag) => (
              <li
                key={tag}
                className="rounded-full bg-[var(--color-primary)]/10 px-2.5 py-0.5 text-xs font-medium text-[var(--color-primary)]"
              >
                {tag}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex items-center gap-5 border-t border-themed pt-4">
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
          className={`absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-full border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] ${
            saved
              ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
              : "border-themed surface-card text-themed-muted hover:border-themed hover:text-themed"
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
      <span className="text-base font-bold tabular-nums text-themed">
        {fmtCompact(value)}
      </span>
      <span className="text-[11px] uppercase tracking-wide text-themed-dim">
        {label}
      </span>
    </div>
  );
}
