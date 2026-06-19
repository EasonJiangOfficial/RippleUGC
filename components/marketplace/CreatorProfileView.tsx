/**
 * Public creator profile view (server component, presentational).
 *
 * Renders a CreatorPublicProfile — the public /creators/[slug] page. Pure +
 * static (no client hooks): hero, live-stat band, work grid, accounts, brands,
 * about, a contact form, and a link to the generated portfolio site when live.
 *
 * Aesthetic: theme-aware editorial to match the app — themed surfaces, Inter
 * body, mono tabular stat numerals, serif reserved for one-word emphasis.
 */
import Link from "next/link";
// Pure module (no "use client") — this is a SERVER component, so it must import
// the formatter from a non-client boundary or calling it throws at runtime.
import { fmtCompact } from "@/components/leaderboard/format";
import { PlatformGlyph } from "./PlatformGlyph";
import { InquiryForm } from "./InquiryForm";
import type {
  CreatorPublicProfile,
  MarketplaceAccount,
  MarketplaceVideo,
} from "@/lib/marketplace/types";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col">
      <span className="font-mono text-2xl tabular-nums text-themed sm:text-3xl">
        {fmtCompact(value)}
      </span>
      <span className="mt-1 text-xs uppercase tracking-wider text-themed-dim">
        {label}
      </span>
    </div>
  );
}

function WorkTile({ video }: { video: MarketplaceVideo }) {
  const inner = (
    <div className="group relative aspect-[9/16] overflow-hidden rounded-lg border border-themed surface-secondary">
      {video.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={video.thumbnailUrl}
          alt={video.caption ?? "Creator work"}
          loading="lazy"
          className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-themed-dim">
          <PlatformGlyph platform={video.platform} className="h-8 w-8" />
        </div>
      )}
      {/* Dark gradient sits over the photo for legibility — intentional. */}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent p-3">
        <div className="flex items-center gap-1.5 text-white">
          <PlatformGlyph platform={video.platform} className="h-3.5 w-3.5" />
          <span className="font-mono text-sm tabular-nums">
            {fmtCompact(video.views)}
          </span>
        </div>
      </div>
    </div>
  );
  if (!video.permalinkUrl) return inner;
  return (
    <a
      href={video.permalinkUrl}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="block rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
    >
      {inner}
    </a>
  );
}

function AccountCard({ account }: { account: MarketplaceAccount }) {
  const body = (
    <div className="flex items-center gap-3 rounded-xl surface-card p-4 transition hover:border-themed">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full surface-secondary text-themed-muted">
        {account.profilePictureUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={account.profilePictureUrl}
            alt={account.username}
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <PlatformGlyph platform={account.platform} className="h-5 w-5" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <PlatformGlyph platform={account.platform} className="h-3.5 w-3.5 text-themed-muted" />
          <span className="truncate text-sm font-medium text-themed">
            @{account.username}
          </span>
        </div>
        <span className="font-mono text-xs tabular-nums text-themed-muted">
          {fmtCompact(account.followers)} followers
        </span>
      </div>
    </div>
  );
  if (!account.profileUrl) return body;
  return (
    <a
      href={account.profileUrl}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="block rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
    >
      {body}
    </a>
  );
}

export function CreatorProfileView({
  profile,
}: {
  profile: CreatorPublicProfile;
}) {
  return (
    <div className="mx-auto max-w-5xl px-5 py-10 sm:py-16">
      {/* Hero */}
      <header className="flex flex-col items-start gap-6 sm:flex-row sm:items-center">
        <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl surface-secondary text-2xl font-medium text-themed-muted ring-1 ring-[var(--glass-border)] sm:h-28 sm:w-28">
          {profile.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={profile.avatarUrl}
              alt={profile.displayName}
              className="h-full w-full object-cover"
            />
          ) : (
            initials(profile.displayName)
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-4xl font-semibold leading-tight text-themed sm:text-5xl">
            {profile.displayName}
          </h1>
          {profile.headline && (
            <p className="mt-2 max-w-2xl text-lg text-themed-muted">
              {profile.headline}
            </p>
          )}
          {profile.location && (
            <p className="mt-1 text-sm text-themed-muted">{profile.location}</p>
          )}
          {profile.tags.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-2">
              {profile.tags.map((tag) => (
                <li
                  key={tag}
                  className="rounded-full surface-secondary px-3 py-1 text-xs text-themed-muted"
                >
                  {tag}
                </li>
              ))}
            </ul>
          )}
        </div>
      </header>

      {/* Stat band */}
      <section className="mt-10 grid grid-cols-3 gap-6 rounded-2xl surface-card px-6 py-6">
        <Stat label="Total views" value={profile.totalViews} />
        <Stat label="Videos" value={profile.videoCount} />
        <Stat label="Followers" value={profile.followers} />
      </section>

      {profile.generatedSiteUrl && (
        <div className="mt-6">
          <a
            href={profile.generatedSiteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full bg-[var(--color-primary)] px-5 py-2.5 text-sm font-medium text-white transition hover:opacity-90"
          >
            View full portfolio →
          </a>
        </div>
      )}

      {/* Trending — recent climbers (distinct from all-time top below). */}
      {profile.trendingVideos.length > 0 && (
        <section className="mt-14">
          <h2 className="text-2xl font-semibold text-themed">Trending now</h2>
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {profile.trendingVideos.map((v) => (
              <WorkTile key={`trending-${v.postId}`} video={v} />
            ))}
          </div>
        </section>
      )}

      {/* Top performing — all-time best work (viral). */}
      {profile.topVideos.length > 0 && (
        <section className="mt-14">
          <h2 className="text-2xl font-semibold text-themed">Top performing</h2>
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {profile.topVideos.map((v) => (
              <WorkTile key={`top-${v.postId}`} video={v} />
            ))}
          </div>
        </section>
      )}

      {/* Accounts */}
      {profile.topAccounts.length > 0 && (
        <section className="mt-14">
          <h2 className="text-2xl font-semibold text-themed">Where to find me</h2>
          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {profile.topAccounts.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
          </div>
        </section>
      )}

      {/* Brands */}
      {profile.brands.length > 0 && (
        <section className="mt-14">
          <h2 className="text-2xl font-semibold text-themed">Brands I&apos;ve worked with</h2>
          <ul className="mt-5 flex flex-wrap gap-2.5">
            {profile.brands.map((b) => {
              const inner = (
                <span className="flex items-center gap-2">
                  {b.logoUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={b.logoUrl}
                      alt={b.name}
                      loading="lazy"
                      className="h-5 w-5 shrink-0 rounded object-cover"
                    />
                  )}
                  {b.name}
                </span>
              );
              return (
                <li
                  key={b.key}
                  className="rounded-lg surface-secondary px-4 py-2 text-sm text-themed-muted"
                >
                  {b.websiteUrl ? (
                    <a
                      href={b.websiteUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="hover:text-themed"
                    >
                      {inner}
                    </a>
                  ) : (
                    inner
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* About */}
      {profile.bio && (
        <section className="mt-14 max-w-2xl">
          <h2 className="text-2xl font-semibold text-themed">About</h2>
          <p className="mt-4 whitespace-pre-line leading-relaxed text-themed-muted">
            {profile.bio}
          </p>
        </section>
      )}

      {/* Contact */}
      <section id="contact" className="mt-16 max-w-2xl">
        <h2 className="text-2xl font-semibold text-themed">
          Work with {profile.displayName.split(" ")[0]}
        </h2>
        <p className="mt-2 text-sm text-themed-muted">
          Send a message — it goes straight to {profile.displayName.split(" ")[0]}&apos;s inbox.
        </p>
        <div className="mt-5">
          <InquiryForm slug={profile.slug} creatorName={profile.displayName} />
        </div>
      </section>

      {/* Back to directory */}
      <footer className="mt-16 border-t border-themed pt-8">
        <Link
          href="/marketplace"
          className="text-sm text-themed-muted transition hover:text-themed"
        >
          ← Browse all creators
        </Link>
      </footer>
    </div>
  );
}
