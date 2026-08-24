/**
 * Public creator profile view (server component, presentational).
 *
 * Renders a CreatorPublicProfile — the public /creators/[slug] page. Pure +
 * static (no client hooks): a creator-card hero (cover band + avatar + name +
 * "Work with me" CTA + inline stats), work grid, accounts, brands, about, and a
 * contact form.
 *
 * Aesthetic: a polished, consumer-facing CREATOR card — clean + minimal but
 * warm and confident, NOT the admin editorial/mono system. Numerals are bold
 * display (no monospace); one purposeful blue accent (CTA, tags, cover band).
 */
// import Link from "next/link"; // disabled with the /marketplace back-link (owner directive 2026-07-17); restore alongside the footer link below
// Pure module (no "use client") — this is a SERVER component, so it must import
// the formatter from a non-client boundary or calling it throws at runtime.
import { fmtCompact } from "@/components/leaderboard/format";
import { PlatformGlyph } from "./PlatformGlyph";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { InquiryForm } from "./InquiryForm";
// Client island: self-heals the (public) marketplace thumbnail and swaps to the
// glyph fallback on terminal failure instead of a broken-image icon.
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import type {
  CreatorPublicProfile,
  MarketplaceAccount,
  MarketplaceVideo,
} from "@/lib/marketplace/types";
import { formatHandle } from "@/lib/platform-display";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

/** Bold display stat — deliberately NOT monospace (this is a creator card). */
function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="text-2xl font-bold tabular-nums text-themed sm:text-3xl">
        {fmtCompact(value)}
      </div>
      <div className="mt-0.5 text-xs font-medium uppercase tracking-wide text-themed-dim">
        {label}
      </div>
    </div>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <h2 className="text-xl font-bold text-themed">{children}</h2>;
}

function WorkTile({ video }: { video: MarketplaceVideo }) {
  const inner = (
    <div className="group relative aspect-[9/16] overflow-hidden rounded-xl border border-themed surface-secondary">
      <PostThumbnail
        src={video.thumbnailUrl}
        alt={video.caption ?? "Creator work"}
        imgClassName="h-full w-full object-cover transition duration-300 group-hover:scale-105"
        fallback={
          <div className="flex h-full w-full items-center justify-center text-themed-dim">
            <PlatformGlyph platform={video.platform} className="h-8 w-8" />
          </div>
        }
      />
      {/* Dark gradient sits over the photo for legibility — intentional. */}
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-3">
        <div className="flex items-center gap-1.5 text-white">
          <PlatformGlyph platform={video.platform} className="h-3.5 w-3.5" />
          <span className="text-sm font-semibold tabular-nums">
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
      className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      {inner}
    </a>
  );
}

function AccountCard({ account }: { account: MarketplaceAccount }) {
  const body = (
    <div className="flex items-center gap-3 rounded-xl surface-card p-4 transition hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full surface-secondary text-themed-muted">
        {/* Platform CDN avatar URLs are signed and expire; a broken img
            paints its alt text, which ignores the round frame. */}
        <ImageWithFallback
          src={account.profilePictureUrl}
          alt={account.username}
          className="h-full w-full object-cover"
          fallback={<PlatformGlyph platform={account.platform} className="h-5 w-5" />}
        />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <PlatformGlyph platform={account.platform} className="h-3.5 w-3.5 text-themed-muted" />
          <span className="truncate text-sm font-semibold text-themed">
            {formatHandle(account.username)}
          </span>
        </div>
        <span className="text-xs font-medium tabular-nums text-themed-muted">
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
      className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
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
  const firstName = profile.displayName.split(" ")[0];

  return (
    <div className="mx-auto max-w-4xl px-5 py-8 sm:py-12">
      {/* ── Hero: a cohesive creator card ─────────────────────────────────── */}
      <header className="overflow-hidden rounded-3xl border border-themed surface-card">
        {/* Subtle accent cover — warmth without gradient slop. */}
        <div className="h-24 bg-[var(--color-primary)]/[0.08] sm:h-28" />
        <div className="px-6 pb-7 sm:px-8">
          <div className="-mt-14 flex flex-col gap-5 sm:-mt-16 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex items-end gap-4">
              <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl ring-4 ring-[var(--surface)] surface-secondary text-2xl font-bold text-themed-muted sm:h-28 sm:w-28">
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
              <div className="pb-1">
                <h1 className="text-3xl font-bold leading-tight tracking-tight text-themed sm:text-4xl">
                  {profile.displayName}
                </h1>
                {profile.location && (
                  <p className="mt-1 text-sm text-themed-muted">{profile.location}</p>
                )}
              </div>
            </div>
            <a
              href="#contact"
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-[var(--color-primary)] px-6 py-3 text-sm font-semibold text-[var(--color-primary-foreground)] shadow-sm transition hover:opacity-90"
            >
              Work with {firstName} →
            </a>
          </div>

          {profile.headline && (
            <p className="mt-5 max-w-2xl text-base leading-relaxed text-themed-muted">
              {profile.headline}
            </p>
          )}

          {profile.tags.length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-2">
              {profile.tags.map((tag) => (
                <li
                  key={tag}
                  className="rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] px-3 py-1 text-xs font-medium text-[var(--color-primary)]"
                >
                  {tag}
                </li>
              ))}
            </ul>
          )}

          {/* Inline stats — bold, scannable, part of the card. */}
          <div className="mt-7 flex gap-8 border-t border-themed pt-6 sm:gap-14">
            <Stat label="Total views" value={profile.totalViews} />
            <Stat label="Videos" value={profile.videoCount} />
            <Stat label="Followers" value={profile.followers} />
          </div>

          {profile.generatedSiteUrl && (
            <a
              href={profile.generatedSiteUrl}
              target="_blank"
              rel="nofollow noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-[var(--color-primary)] transition hover:opacity-80"
            >
              View full portfolio →
            </a>
          )}
        </div>
      </header>

      {/* Trending — recent climbers (distinct from all-time top below). */}
      {profile.trendingVideos.length > 0 && (
        <section className="mt-12">
          <SectionHeading>Trending now</SectionHeading>
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {profile.trendingVideos.map((v) => (
              <WorkTile key={`trending-${v.postId}`} video={v} />
            ))}
          </div>
        </section>
      )}

      {/* Top performing — all-time best work (viral). */}
      {profile.topVideos.length > 0 && (
        <section className="mt-12">
          <SectionHeading>Top performing</SectionHeading>
          <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
            {profile.topVideos.map((v) => (
              <WorkTile key={`top-${v.postId}`} video={v} />
            ))}
          </div>
        </section>
      )}

      {/* Accounts */}
      {profile.topAccounts.length > 0 && (
        <section className="mt-12">
          <SectionHeading>Where to find me</SectionHeading>
          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {profile.topAccounts.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
          </div>
        </section>
      )}

      {/* Brands */}
      {profile.brands.length > 0 && (
        <section className="mt-12">
          <SectionHeading>Brands I&apos;ve worked with</SectionHeading>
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
                  className="rounded-lg surface-card px-4 py-2 text-sm font-medium text-themed-muted"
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
        <section className="mt-12 max-w-2xl">
          <SectionHeading>About</SectionHeading>
          <p className="mt-4 whitespace-pre-line leading-relaxed text-themed-muted">
            {profile.bio}
          </p>
        </section>
      )}

      {/* Contact — the hero CTA anchors here. */}
      <section id="contact" className="mt-14 scroll-mt-8 rounded-3xl border border-themed surface-card p-6 sm:p-8">
        <SectionHeading>Work with {firstName}</SectionHeading>
        <p className="mt-2 text-sm text-themed-muted">
          Send a message — it goes straight to {firstName}&apos;s inbox.
        </p>
        <div className="mt-5">
          <InquiryForm slug={profile.slug} creatorName={profile.displayName} />
        </div>
      </section>

      {/* Back to directory — disabled (owner directive 2026-07-17 — /marketplace route killed). Restore when re-enabled.
      <footer className="mt-10 border-t border-themed pt-8">
        <Link
          href="/marketplace"
          className="text-sm text-themed-muted transition hover:text-themed"
        >
          ← Browse all creators
        </Link>
      </footer>
      */}
    </div>
  );
}
