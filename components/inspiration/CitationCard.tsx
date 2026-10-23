"use client";

import { useState } from "react";
import {
  Instagram,
  Play,
  Eye,
  ExternalLink,
  Users,
  Layers,
  Megaphone,
  TrendingUp,
  CalendarOff,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import {
  loadedTerminalThumbPixel,
  proxiedThumbUrl,
  selfHealingThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";
import { formatCompact, formatRelativeDays } from "./format";
import type {
  AskCitation,
  AskVideoCitation,
  AskCreatorCitation,
  AskFormatCitation,
} from "@/lib/inspiration/ask";
import { formatHandle } from "@/lib/platform-display";

interface CitationCardProps {
  citation: AskCitation;
  /** Pulse signal — flashes the card when its inline [N] is clicked. */
  flash?: boolean;
}

/**
 * One card in the citation rail. Dispatches on `citation.kind` to render the
 * right variant (video / creator / format) and exposes a `cite-${index}` id
 * so the inline [N] markers in the answer can scroll to it.
 */
export function CitationCard({ citation, flash }: CitationCardProps) {
  const baseClasses =
    "group relative flex flex-col gap-2.5 rounded-xl border border-themed surface-secondary p-3 text-left transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]";
  const flashClass = flash
    ? " ring-2 ring-[var(--color-primary)] [transition:box-shadow_0.25s_ease-out]"
    : "";
  const cls = baseClasses + flashClass;

  switch (citation.kind) {
    case "video":
      return <VideoCitationCard citation={citation} baseClasses={cls} />;
    case "creator":
      return <CreatorCitationCard citation={citation} baseClasses={cls} />;
    case "format":
      return <FormatCitationCard citation={citation} baseClasses={cls} />;
  }
}

/** External profile URL for a creator citation, by platform. */
function profileUrl(platform: string, username: string): string {
  if (platform === "TIKTOK") return `https://www.tiktok.com/@${username}`;
  if (platform === "YOUTUBE") return `https://www.youtube.com/@${username}`;
  return `https://www.instagram.com/${username}`;
}

/** Render the platform glyph for a string platform code. */
function PlatformGlyph({
  platform,
  className,
}: {
  platform: string;
  className?: string;
}) {
  if (platform === "TIKTOK") return <TikTokIcon className={className} />;
  if (platform === "YOUTUBE") return <YouTubeIcon className={className} />;
  return <Instagram className={className} />;
}

interface VariantProps<T extends AskCitation> {
  citation: T;
  baseClasses: string;
}

/**
 * "This item is not from the period you asked about" chip.
 *
 * ─── Why a card needs this at all (owner report, 2026-08) ───────────────────
 * The owner asked *"What are the trending formats this week?"* and the Sources
 * rail rendered cards reading **"trending 2mo ago"** — twice. The prose above
 * them can be as carefully hedged as you like; a card is read on its own, and a
 * two-month-old date sitting under a this-week answer makes the product a liar
 * regardless. Retrieval now filters on a real time window
 * (lib/inspiration/ask-time.ts) and, when the corpus has nothing inside it,
 * keeps the nearest older material rather than returning empty — the CORPUS
 * behaviour that fix preserves is exactly what makes this chip mandatory: the
 * older items still appear, so they must be visibly labelled.
 *
 * Renders nothing at all when the citation is in window, or when no window was
 * asked for, or for a citation persisted before the field existed (both fields
 * are optional on the wire) — so every pre-existing card is untouched.
 */
function OutOfWindowChip({ citation }: { citation: AskCitation }) {
  if (!citation.outsideRequestedWindow) return null;
  const label = citation.requestedWindowLabel ?? "the period you asked about";
  return (
    <Badge
      variant="warning"
      className="!px-2 !py-0 !text-[10px] max-w-full min-w-0 gap-1"
      title={`This item is from outside ${label}: it is shown because the corpus has nothing from ${label}`}
    >
      <CalendarOff className="h-2.5 w-2.5 shrink-0" aria-hidden />
      <span className="truncate">Outside {label}</span>
    </Badge>
  );
}

/** Video citation card — thumbnail + platform glyph + creator + hook. */
function VideoCitationCard({
  citation,
  baseClasses,
}: VariantProps<AskVideoCitation>) {
  const [broken, setBroken] = useState(false);
  // Self-healing /api/thumbnail keyed by the citation's source row — the
  // citation DTO carries `source` (TREND_VIDEO / PUBLIC_CREATOR_VIDEO /
  // TRENDING_FORMAT_EXAMPLE) precisely so the route can resolve the right
  // model and recover an expired signed CDN URL instead of 410ing.
  const proxied = selfHealingThumbUrl(
    citation.trendVideoId,
    citation.source,
    citation.thumbnailUrl,
  );

  return (
    <a
      id={`cite-${citation.index}`}
      href={citation.postUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={baseClasses + " w-40 shrink-0"}
      aria-label={`Open video by ${formatHandle(citation.creatorHandle)} on ${citation.platform}`}
    >
      <div className="relative aspect-[9/16] overflow-hidden rounded-lg surface-card">
        {proxied && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={proxied}
            alt={citation.hook ?? ""}
            loading="lazy"
            decoding="async"
            onError={() => setBroken(true)}
            // /api/thumbnail answers terminal failure with 200 + a 1×1 GIF
            // (never a broken-image glyph), so onError can't catch it — detect
            // the placeholder pixel and flip to the icon fallback.
            onLoad={(e) => {
              if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
            }}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.05]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-themed-dim">
            <Play className="h-6 w-6" />
          </div>
        )}
        {/* Platform glyph overlay.
            `text-white drop-shadow` is correct ONLY over a real thumbnail —
            it relies on the photo for contrast. In the fallback state the
            backdrop is `surface-card`, which is near-white in light mode, so
            a white glyph renders invisible (dark mode hid this: the same
            markup looks fine on a dark card). Track the same condition the
            image does so the glyph can never outlive the backdrop it was
            styled for. */}
        <div className="absolute right-1.5 top-1.5">
          <PlatformGlyph
            platform={citation.platform}
            className={
              proxied && !broken
                ? "h-4 w-4 text-white drop-shadow"
                : "h-4 w-4 text-themed-muted"
            }
          />
        </div>
        {/* View count footer */}
        {citation.viewCount > 0 && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-2 py-1">
            <span className="flex items-center gap-0.5 text-[10px] font-medium text-white">
              <Eye className="h-3 w-3" />
              {formatCompact(citation.viewCount)}
            </span>
          </div>
        )}
        {/* Index pill */}
        <div className="absolute left-1.5 top-1.5">
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-primary)] px-1 text-[10px] font-semibold text-[var(--color-primary-foreground)] shadow">
            {citation.index}
          </span>
        </div>
      </div>
      <div className="min-w-0">
        <p className="truncate text-xs font-medium text-themed">
          {formatHandle(citation.creatorHandle)}
        </p>
        {citation.hook && (
          <p className="line-clamp-2 text-[11px] leading-snug text-themed-muted">
            {citation.hook}
          </p>
        )}
      </div>
      <OutOfWindowChip citation={citation} />
    </a>
  );
}

/** Creator citation card — profile pic + handle + follower/video stats. */
function CreatorCitationCard({
  citation,
  baseClasses,
}: VariantProps<AskCreatorCitation>) {
  const [broken, setBroken] = useState(false);
  // Profile pics stay on the byte-forwarding proxy: /api/thumbnail self-heals
  // VIDEO rows only (no PublicCreator source type), and the platform-glyph
  // fallback below is an acceptable render when a pic eventually expires.
  const proxied = proxiedThumbUrl(citation.profilePicUrl);

  return (
    <a
      id={`cite-${citation.index}`}
      href={profileUrl(citation.platform, citation.username)}
      target="_blank"
      rel="noopener noreferrer"
      className={baseClasses + " w-56 shrink-0"}
      aria-label={`Open ${formatHandle(citation.username)} on ${citation.platform}`}
    >
      <div className="flex items-center gap-3">
        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-full surface-card ring-1 ring-[var(--glass-border)]">
          {proxied && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={proxied}
              alt={`${citation.displayName ?? citation.username} profile photo`}
              loading="lazy"
              decoding="async"
              onError={() => setBroken(true)}
              // /api/thumbnail answers terminal failure with 200 + a 1×1 GIF
              // (never a broken-image glyph), so onError can't catch it — detect
              // the placeholder pixel and flip to the icon fallback.
              onLoad={(e) => {
                if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
              }}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-themed-dim">
              <PlatformGlyph
                platform={citation.platform}
                className="h-5 w-5"
              />
            </div>
          )}
          <span className="absolute -bottom-0.5 -right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-primary)] px-1 text-[10px] font-semibold text-[var(--color-primary-foreground)] shadow ring-2 ring-[var(--background)]">
            {citation.index}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <PlatformGlyph
              platform={citation.platform}
              className="h-3 w-3 shrink-0 text-themed-muted"
            />
            <p className="truncate text-xs font-semibold text-themed">
              {formatHandle(citation.username)}
            </p>
            <ExternalLink className="h-3 w-3 shrink-0 text-themed-dim opacity-0 transition-opacity group-hover:opacity-60" />
          </div>
          {citation.displayName && (
            <p className="truncate text-[11px] text-themed-muted">
              {citation.displayName}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-themed-muted">
        {citation.followerCount != null && (
          <span className="flex items-center gap-1">
            <Users className="h-3 w-3 text-themed-dim" />
            <span className="tabular-nums">
              {formatCompact(citation.followerCount)}
            </span>{" "}
            followers
          </span>
        )}
        <span className="flex items-center gap-1">
          <Play className="h-3 w-3 text-themed-dim" />
          <span className="tabular-nums">{citation.videoCount}</span> videos
        </span>
      </div>
      {/* Niche + campaign attachment. Both are rendered because the owner's
          2026-07-29 report turned on exactly this: a creator card showed a
          "Gambling" niche chip inside the answer to a Phrasly question, and
          nothing on the card said which campaign (if any) the creator was
          actually attached to. `campaignName` is optional on the wire — a
          citation persisted before it shipped simply renders the niche chip
          alone, as before. */}
      {(citation.nicheName || citation.campaignName) && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {citation.nicheName && (
            <Badge variant="glass" className="!px-2 !py-0 !text-[10px]">
              {citation.nicheName}
            </Badge>
          )}
          {citation.campaignName && (
            // Deliberately NOT styled like the niche chip beside it. Two
            // identical grey pills reading "Study" and "Phrasly" tell the user
            // nothing about which is which, and this row exists precisely so a
            // creator's campaign attachment is unambiguous on screen. The
            // megaphone glyph + blue tint mark it as the campaign.
            //
            // `max-w-full` + `min-w-0` on the pill and `truncate` on an INNER
            // span, not on the Badge itself: Badge renders `inline-flex`, and
            // `text-overflow` does not apply to a flex container — a long
            // campaign name ("Phrasly Q3 Back-To-School Push (Northern
            // Hemisphere)") overflowed the card edge instead of ellipsizing
            // until the truncation moved onto a child. Verified at 1440px and
            // 390px, light and dark.
            <Badge
              variant="default"
              className="!px-2 !py-0 !text-[10px] max-w-full min-w-0 gap-1 border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)]"
              title={`Attached to the ${citation.campaignName} UGC deal`}
            >
              <Megaphone className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{citation.campaignName}</span>
            </Badge>
          )}
        </div>
      )}
      <OutOfWindowChip citation={citation} />
    </a>
  );
}

/**
 * Format citation card — name + description + niches + example count.
 *
 * There is no in-app format-detail destination to link the whole card to
 * (the `/inspiration` page has no `?format=` deep link), so — unlike the
 * video/creator cards — this is NOT a single anchor. Each example-video
 * thumbnail below is its OWN real `<a>` link to that video's post — always,
 * regardless of platform. This is deliberately OUT OF SCOPE for the
 * inline-slide-out work: TrendingFormatCard's own example thumbnails now
 * open the on-RippleUGC slide-out for INSTAGRAM (falling back to a plain
 * link only for TIKTOK/YOUTUBE, which have no playable media path), but
 * this citation card was not part of that change and keeps linking out for
 * every platform. This also fills the space that used to render as a dead
 * gap below the tags when the card had no thumbnails to show.
 */
function FormatCitationCard({
  citation,
  baseClasses,
}: VariantProps<AskFormatCitation>) {
  // Optional on the wire — citations persisted before 2026-07-31 carry
  // neither field and simply render without the stat row, as before.
  const trendingLabel = citation.trendingSince
    ? formatRelativeDays(citation.trendingSince)
    : null;
  const peakViews = citation.peakExampleViews ?? 0;
  return (
    <div id={`cite-${citation.index}`} className={baseClasses + " w-64 shrink-0"}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary)] px-1 text-[10px] font-semibold text-[var(--color-primary-foreground)] shadow">
          {citation.index}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <Layers className="h-3 w-3 shrink-0 text-themed-dim" />
            <p className="truncate text-xs font-semibold text-themed">
              {citation.name}
            </p>
          </div>
          <p className="line-clamp-2 text-[11px] leading-snug text-themed-muted">
            {citation.description}
          </p>
        </div>
      </div>
      {/* Popularity evidence — the numbers a "most popular formats" answer
          ranks by, on the card so the ranking is verifiable at a glance. */}
      {(peakViews > 0 || trendingLabel) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-themed-muted">
          {peakViews > 0 && (
            <span className="flex items-center gap-1">
              <Eye className="h-3 w-3 text-themed-dim" />
              <span className="tabular-nums">{formatCompact(peakViews)}</span>{" "}
              peak views
            </span>
          )}
          {trendingLabel && (
            <span
              className="flex items-center gap-1"
              title={`Last confirmed trending ${citation.trendingSince?.slice(0, 10)}`}
            >
              <TrendingUp className="h-3 w-3 text-themed-dim" />
              trending {trendingLabel}
            </span>
          )}
        </div>
      )}
      {/* The chip that stops "trending 2mo ago" from sitting unchallenged
          under a "this week" answer — see OutOfWindowChip. */}
      <OutOfWindowChip citation={citation} />
      <div className="flex flex-wrap items-center gap-1">
        {citation.nicheNames.slice(0, 3).map((name) => (
          <Badge
            key={name}
            variant="glass"
            className="!px-2 !py-0 !text-[10px]"
          >
            {name}
          </Badge>
        ))}
        {citation.exampleCount > 0 && (
          <Badge variant="success" className="!px-2 !py-0 !text-[10px]">
            {citation.exampleCount}{" "}
            {citation.exampleCount === 1 ? "example" : "examples"}
          </Badge>
        )}
      </div>
      {citation.exampleVideos.length > 0 && (
        <div className="grid grid-cols-3 gap-1">
          {citation.exampleVideos.map((v) => (
            <FormatExampleThumb key={v.id} video={v} />
          ))}
        </div>
      )}
    </div>
  );
}

/** One clickable example-video thumbnail inside a format citation card. */
function FormatExampleThumb({
  video,
}: {
  video: AskFormatCitation["exampleVideos"][number];
}) {
  const [broken, setBroken] = useState(false);
  // Same self-healing route + row type TrendingFormatCard uses for its own
  // example thumbnails — the stored signed CDN URL expires within hours.
  const proxied = selfHealingThumbUrl(
    video.id,
    "TRENDING_FORMAT_EXAMPLE",
    video.thumbnailUrl,
  );
  return (
    <a
      href={video.postUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="group/thumb relative block aspect-[9/16] overflow-hidden rounded-md surface-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
      aria-label={`Open example video with ${formatCompact(video.viewCount)} views`}
    >
      {proxied && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={proxied}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          onLoad={(e) => {
            if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
          }}
          className="h-full w-full object-cover transition-transform duration-300 group-hover/thumb:scale-[1.08]"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-themed-dim">
          <Play className="h-3.5 w-3.5" />
        </div>
      )}
      {/* Same fallback-contrast rule as the larger card above — white-on-white
          in light mode whenever the thumbnail is missing or expired. */}
      <PlatformGlyph
        platform={video.platform}
        className={
          proxied && !broken
            ? "absolute right-0.5 top-0.5 h-3 w-3 text-white drop-shadow"
            : "absolute right-0.5 top-0.5 h-3 w-3 text-themed-muted"
        }
      />
    </a>
  );
}
