/**
 * Public creator portfolio. Callers: app/portfolio/[slug]/page.tsx and
 * CreatorProfileView.test.tsx. DTO: CreatorPublicProfile (niches, communities,
 * viewsSeries, publicEmail). Owner: Connect with me + all prior portfolio asks.
 */
import { fmtCompact } from "@/components/leaderboard/format";
import { formatViewCount } from "@/lib/format-views";
import { PlatformGlyph } from "./PlatformGlyph";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { InquiryForm } from "./InquiryForm";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { PortfolioMarquee } from "./PortfolioMarquee";
import { PortfolioAnalyticsCharts } from "./PortfolioAnalyticsCharts";
import { PortfolioStatsStrip } from "./PortfolioStatsStrip";
import { visibleText } from "@/lib/marketplace/visible-text";
import { normalizePortfolioDisplay } from "@/lib/marketplace/profile-display";
import type {
  CreatorPublicProfile,
  MarketplaceAccount,
  MarketplaceBrand,
  MarketplaceVideo,
} from "@/lib/marketplace/types";
import { formatHandle } from "@/lib/platform-display";
import "./portfolio-motion.css";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function formatEngagementRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0%";
  return `${(rate * 100).toFixed(1)}%`;
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-2xl font-medium tracking-tight text-themed sm:text-3xl">
      {children}
    </h2>
  );
}

function NichePills({ niches }: { niches: readonly string[] }) {
  if (niches.length === 0) return null;
  return (
    <div data-testid="portfolio-niches" className="min-w-0">
      <h2 className="text-xs font-medium uppercase tracking-[0.18em] text-[var(--color-primary)]">
        Niches
      </h2>
      <ul className="mt-3 flex flex-wrap content-start gap-2">
        {niches.map((niche) => (
          <li
            key={niche}
            className="inline-flex items-center rounded-full border border-themed bg-[var(--surface-secondary)] px-3 py-1 text-sm text-themed"
          >
            {niche}
          </li>
        ))}
      </ul>
    </div>
  );
}

function WorkTile({ video }: { video: MarketplaceVideo }) {
  const inner = (
    <div className="group relative aspect-[9/16] w-full overflow-hidden rounded-xl border border-themed surface-secondary">
      <PostThumbnail
        src={video.thumbnailUrl}
        alt={video.caption ?? "Creator work"}
        imgClassName="h-full w-full object-cover transition duration-300 group-hover:scale-105 motion-reduce:transition-none"
        fallback={
          <div className="flex h-full w-full items-center justify-center text-themed-dim">
            <PlatformGlyph platform={video.platform} className="h-8 w-8" />
          </div>
        }
      />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[rgb(24_24_27/0.75)] to-transparent p-3">
        <div className="flex items-center gap-1.5 text-white">
          <PlatformGlyph platform={video.platform} className="h-3.5 w-3.5" />
          <span className="text-sm font-semibold tabular-nums">
            {formatViewCount(video.views)}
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
      className="block w-full rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      {inner}
    </a>
  );
}

function WorkSlider({
  label,
  videos,
}: {
  label: string;
  videos: MarketplaceVideo[];
}) {
  return (
    <PortfolioMarquee label={label} itemClassName="w-[148px] sm:w-[196px]">
      {videos.map((v) => (
        <WorkTile key={v.postId} video={v} />
      ))}
    </PortfolioMarquee>
  );
}

function AccountCard({ account }: { account: MarketplaceAccount }) {
  const body = (
    <div className="flex items-center gap-3 rounded-xl border border-themed surface-card p-4 transition hover:border-[color-mix(in_srgb,var(--color-primary)_40%,transparent)]">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full surface-secondary text-themed-muted">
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

function BrandChip({ brand }: { brand: MarketplaceBrand }) {
  const inner = (
    <div className="flex items-center gap-3 rounded-xl border border-themed surface-card p-4">
      <div
        className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg surface-secondary text-sm font-medium text-themed-muted"
        aria-hidden="true"
      >
        {brand.logoUrl ? (
          <ImageWithFallback
            src={brand.logoUrl}
            alt={brand.name}
            className="h-full w-full object-cover"
            fallback={<span>{brand.name.charAt(0)}</span>}
          />
        ) : (
          brand.name.charAt(0)
        )}
      </div>
      <span className="min-w-0 truncate text-sm font-medium text-themed">
        {brand.name}
      </span>
    </div>
  );
  if (!brand.websiteUrl) return inner;
  return (
    <a
      href={brand.websiteUrl}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      {inner}
    </a>
  );
}

export function CreatorProfileView({
  profile,
  preview = false,
}: {
  profile: CreatorPublicProfile;
  /** Settings live preview: show Connect even when email is empty. */
  preview?: boolean;
}) {
  const firstName = profile.displayName.split(" ")[0];
  const bio = visibleText(profile.bio);
  const headline = visibleText(profile.headline);
  const hasWork =
    profile.trendingVideos.length > 0 || profile.topVideos.length > 0;
  const publicEmail = visibleText(profile.publicEmail);
  const showConnect = Boolean(publicEmail) || preview;
  const ig = profile.topAccounts.find((a) => a.platform === "INSTAGRAM" && a.profileUrl);
  const tt = profile.topAccounts.find((a) => a.platform === "TIKTOK" && a.profileUrl);
  const niches = profile.niches.filter((n) => n.trim().length > 0);
  const display = normalizePortfolioDisplay(profile.display);

  return (
    <div className="mx-auto max-w-5xl px-5 py-8 sm:py-12">
      <header className="portfolio-hero-in">
        <div
          className={
            niches.length > 0
              ? "grid grid-cols-1 items-start gap-6 md:grid-cols-2 md:gap-12"
              : "min-w-0"
          }
        >
          <div className="min-w-0">
            <div className="flex items-start gap-4">
              <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl surface-secondary text-2xl font-medium text-themed-muted sm:h-24 sm:w-24">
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
                <p className="text-xs font-medium uppercase tracking-[0.18em] text-[var(--color-primary)]">
                  Creator
                </p>
                <h1 className="mt-1 break-words text-3xl font-medium tracking-tight text-themed sm:text-4xl">
                  {profile.displayName}
                </h1>
                {profile.location && (
                  <p className="mt-2 text-sm text-themed-muted">{profile.location}</p>
                )}
              </div>
            </div>

            {headline && (
              <p className="mt-4 max-w-xl text-base leading-relaxed text-themed-muted">
                {headline}
              </p>
            )}
            {bio && (
              <p
                data-testid="portfolio-bio"
                className="mt-3 max-w-xl whitespace-pre-line text-base leading-relaxed text-themed-muted"
              >
                {bio}
              </p>
            )}

            {(publicEmail || profile.acceptsInquiries) && (
              <a
                href={publicEmail ? "#connect" : "#contact"}
                className="mt-5 inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary)] px-6 py-3 text-sm font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90 active:scale-[0.98]"
              >
                Work with {firstName}
              </a>
            )}
          </div>
          <NichePills niches={niches} />
        </div>
      </header>

      <PortfolioStatsStrip
        totalViews={profile.totalViews}
        campaignViews={profile.campaignViews}
        videoCount={profile.videoCount}
        followers={profile.followers}
        engagementRate={profile.engagementRate}
        display={display}
      />

      <section className="mt-16">
        <PortfolioAnalyticsCharts profile={profile} display={display} />
      </section>

      {profile.trendingVideos.length > 0 && (
        <section className="mt-16">
          <SectionHeading>Trending now</SectionHeading>
          <WorkSlider label="Trending now" videos={profile.trendingVideos} />
        </section>
      )}

      {profile.topVideos.length > 0 && (
        <section className="mt-16">
          <SectionHeading>Top performing</SectionHeading>
          <WorkSlider label="Top performing" videos={profile.topVideos} />
        </section>
      )}

      {!hasWork && (
        <p className="mt-16 text-sm text-themed-muted">
          Videos appear here as they sync.
        </p>
      )}

      {profile.topAccounts.length > 0 && (
        <section className="mt-16">
          <SectionHeading>Where to find me</SectionHeading>
          <PortfolioMarquee label="Where to find me">
            {profile.topAccounts.map((a) => (
              <AccountCard key={a.id} account={a} />
            ))}
          </PortfolioMarquee>
        </section>
      )}

      {profile.brands.length > 0 && (
        <section className="mt-16" data-testid="portfolio-ugc-deals-slider">
          <SectionHeading>UGC Deal(s)</SectionHeading>
          <PortfolioMarquee label="UGC Deal(s)">
            {profile.brands.map((b) => (
              <BrandChip key={b.key} brand={b} />
            ))}
          </PortfolioMarquee>
        </section>
      )}

      {profile.communities.length > 0 && (
        <section className="mt-16">
          <SectionHeading>Communities I&apos;m in</SectionHeading>
          <ul className="mt-4 flex flex-wrap gap-2.5">
            {profile.communities.map((c) => (
              <li key={c.key}>
                <BrandChip brand={c} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {showConnect && (
        <section
          id="connect"
          className="mt-16 scroll-mt-8 rounded-xl border border-themed surface-card p-6 sm:p-8"
        >
          <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
            {profile.avatarUrl && (
              <div className="h-28 w-28 shrink-0 overflow-hidden rounded-xl surface-secondary">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={profile.avatarUrl}
                  alt={profile.displayName}
                  className="h-full w-full object-cover"
                />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <SectionHeading>Connect with me</SectionHeading>
              <ul className="mt-4 space-y-3 text-base text-themed">
                <li>
                  <span className="mr-2 text-themed-muted">Email</span>
                  {publicEmail ? (
                    <a
                      href={`mailto:${publicEmail}`}
                      className="font-medium text-[var(--color-primary)] underline underline-offset-4"
                    >
                      {publicEmail}
                    </a>
                  ) : (
                    <span className="text-themed-muted">
                      Add a public contact email to show Connect with me.
                    </span>
                  )}
                </li>
                {ig?.profileUrl && (
                  <li>
                    <span className="mr-2 text-themed-muted">Instagram</span>
                    <a
                      href={ig.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="font-medium text-themed underline underline-offset-4"
                    >
                      {formatHandle(ig.username)}
                    </a>
                  </li>
                )}
                {tt?.profileUrl && (
                  <li>
                    <span className="mr-2 text-themed-muted">TikTok</span>
                    <a
                      href={tt.profileUrl}
                      target="_blank"
                      rel="noopener noreferrer nofollow"
                      className="font-medium text-themed underline underline-offset-4"
                    >
                      {formatHandle(tt.username)}
                    </a>
                  </li>
                )}
              </ul>
            </div>
          </div>
        </section>
      )}

      {profile.acceptsInquiries && (
        <section
          id="contact"
          className="mt-16 scroll-mt-8 rounded-xl border border-themed surface-card p-6 sm:p-8"
        >
          <SectionHeading>Work with {firstName}</SectionHeading>
          <p className="mt-2 text-sm text-themed-muted">
            Send a message. It goes straight to {firstName}&apos;s inbox.
          </p>
          <div className="mt-5">
            <InquiryForm slug={profile.slug} creatorName={profile.displayName} />
          </div>
        </section>
      )}
    </div>
  );
}
