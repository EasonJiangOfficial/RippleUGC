"use client";

/**
 * CampaignLeaderboard — shown on the brand-facing /brand/creators page and
 * creator-facing brand campaign page.
 *
 * Two modes:
 *  - "creators": aggregated by creator across the whole brand program
 *                (tap row → creatorDetailHref, if provided)
 *  - "videos":   top individual videos across the program (tap → platform URL)
 *
 * Pagination: 5 rows per page, up to 10-page window in the page selector,
 * left/right arrows to scroll the window for larger programs.
 */
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Trophy,
  Eye,
  Video,
  Users,
  ExternalLink,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  DollarSign,
} from "lucide-react";
import { TikTokIcon, InstagramIcon } from "@/components/ui/PlatformIcon";
import { formatHandle } from "@/lib/platform-display";

type View = "creators" | "videos";

interface Handle {
  platform: string;
  username: string;
}

interface CreatorEntry {
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  videoCount: number;
  totalViews: number;
  // OMITTED (key absent, not zeroed) by the API for non-leadership viewers
  // (ordinary roster members, EDITOR/HEAD_EDITOR/VA team roles) — only the
  // brand OWNER/MANAGER receive this. See the money visibility gate in
  // app/api/campaigns/[id]/program-leaderboard/route.ts.
  totalPaid?: number;
  joinedAt: string | null;
  handles: Handle[];
  accountCount: number;
}

interface VideoEntry {
  rank: number;
  postId: string;
  creatorId: string;
  creatorName: string | null;
  creatorImage: string | null;
  caption: string | null;
  thumbnail: string | null;
  platform: string;
  username: string;
  platformPostId: string | null;
  postUrl: string | null;
  postedAt: string | null;
  views: number;
}

const PAGE_SIZE = 5;
const PAGE_WINDOW = 10; // show at most 10 page buttons at a time

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function fmtDate(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return d.toLocaleDateString("en-US");
}

// The "detailed" creator row/header share this grid template. The trailing
// "Total Paid" column only exists when the viewer is allowed to see money —
// drop it from the template entirely (repeat(3,...) vs repeat(4,...)) rather
// than leaving a blank cell.
function detailedGridCols(showMoney: boolean): string {
  return showMoney
    ? "grid-cols-[28px_36px_minmax(160px,1.4fr)_repeat(4,minmax(80px,1fr))]"
    : "grid-cols-[28px_36px_minmax(160px,1.4fr)_repeat(3,minmax(80px,1fr))]";
}

function PlatformMark({
  platform,
  className = "w-3.5 h-3.5",
}: {
  platform: string;
  className?: string;
}) {
  const p = platform.toUpperCase();
  if (p === "TIKTOK") return <TikTokIcon className={className} />;
  if (p === "INSTAGRAM") return <InstagramIcon className={className} />;
  return <span className={className}>{platform.slice(0, 1)}</span>;
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) return <span className="text-lg" title="1st">🥇</span>;
  if (rank === 2) return <span className="text-lg" title="2nd">🥈</span>;
  if (rank === 3) return <span className="text-lg" title="3rd">🥉</span>;
  return (
    <span className="w-7 h-7 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
      {rank}
    </span>
  );
}

interface Props {
  campaignId: string;
  /**
   * Optional path template for the creator-detail page. When provided,
   * creator rows become clickable. Use `:creatorId` as the placeholder
   * (e.g. "/brand/creators/:creatorId"). When omitted, creator rows are
   * non-interactive (surface metrics only).
   */
  creatorDetailHref?: string;
  /**
   * Controls which per-creator metrics render on each row.
   *  - "compact"  → handles + videoCount + totalViews (default)
   *  - "detailed" → accounts, videos, total views, total paid, joined
   *    (used on /brand/creators where the leaderboard replaces the table)
   */
  creatorRowDetail?: "compact" | "detailed";
}

export function CampaignLeaderboard({
  campaignId,
  creatorDetailHref,
  creatorRowDetail = "compact",
}: Props) {
  const router = useRouter();
  const [view, setView] = useState<View>("creators");
  const [expanded, setExpanded] = useState(true);
  const [loading, setLoading] = useState(true);
  const [creators, setCreators] = useState<CreatorEntry[]>([]);
  const [videos, setVideos] = useState<VideoEntry[]>([]);

  // Page is 1-indexed; window is the leftmost page button in the 10-page window.
  const [page, setPage] = useState(1);
  const [windowStart, setWindowStart] = useState(1);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setPage(1);
    setWindowStart(1);
    fetch(`/api/campaigns/${campaignId}/program-leaderboard?view=${view}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => {
        if (cancelled) return;
        if (view === "creators") {
          setCreators(Array.isArray(data) ? data : []);
        } else {
          setVideos(Array.isArray(data) ? data : []);
        }
      })
      .catch(() => {
        if (cancelled) return;
        if (view === "creators") setCreators([]);
        else setVideos([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId, view]);

  const rows = view === "creators" ? creators : videos;
  // Money visibility is derived from the fetched data, not a static prop:
  // the API omits `totalPaid` entirely for non-leadership viewers, so a
  // requester only ever sees it if at least one returned entry carries the
  // key. Leadership sees it on every row (all-or-nothing per requester).
  const showMoney = creators.some((c) =>
    Object.prototype.hasOwnProperty.call(c, "totalPaid"),
  );
  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const pagedRows = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return rows.slice(start, start + PAGE_SIZE);
  }, [rows, page]);

  const windowEnd = Math.min(windowStart + PAGE_WINDOW - 1, totalPages);
  const visiblePages = Array.from(
    { length: windowEnd - windowStart + 1 },
    (_, i) => windowStart + i,
  );
  const canScrollLeft = windowStart > 1;
  const canScrollRight = windowEnd < totalPages;

  const gotoPage = (p: number) => {
    const next = Math.max(1, Math.min(totalPages, p));
    setPage(next);
    if (next < windowStart) setWindowStart(next);
    if (next > windowEnd) setWindowStart(Math.max(1, next - PAGE_WINDOW + 1));
  };

  const scrollWindow = (direction: "left" | "right") => {
    if (direction === "left") {
      const next = Math.max(1, windowStart - PAGE_WINDOW);
      setWindowStart(next);
      setPage(next);
    } else {
      const next = Math.min(
        Math.max(1, totalPages - PAGE_WINDOW + 1),
        windowStart + PAGE_WINDOW,
      );
      setWindowStart(next);
      setPage(next);
    }
  };

  const empty = !loading && rows.length === 0;
  const showPagination = !loading && !empty && rows.length > PAGE_SIZE;

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className="chart-card overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-5 py-4 border-b border-themed flex items-center gap-3"
        aria-expanded={expanded}
      >
        <span
          aria-hidden
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]"
        >
          <Trophy className="w-[18px] h-[18px]" />
        </span>
        <h3 className="text-[15px] font-semibold tracking-tight text-themed flex-1 text-left">
          Leaderboard
        </h3>
        <ChevronDown
          className={`w-4 h-4 text-themed-dim transition-transform ${
            expanded ? "rotate-180" : ""
          }`}
        />
      </button>

      {expanded && (
        <>
          {/* View toggle */}
          <div className="px-5 pt-4 pb-2 flex gap-2">
            <button
              type="button"
              onClick={() => setView("creators")}
              className={
                "flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors " +
                (view === "creators"
                  ? "bg-themed-hover border-themed text-themed"
                  : "border-transparent text-themed-muted hover:text-themed")
              }
              aria-pressed={view === "creators"}
            >
              <Users className="w-3.5 h-3.5" />
              Creators
            </button>
            <button
              type="button"
              onClick={() => setView("videos")}
              className={
                "flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border transition-colors " +
                (view === "videos"
                  ? "bg-themed-hover border-themed text-themed"
                  : "border-transparent text-themed-muted hover:text-themed")
              }
              aria-pressed={view === "videos"}
            >
              <Video className="w-3.5 h-3.5" />
              Videos
            </button>
          </div>

          {loading ? (
            <div className="divide-y divide-themed">
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-3 px-4 py-2.5 animate-pulse"
                >
                  <div className="w-7 h-7 rounded-full bg-themed-hover" />
                  <div className="w-8 h-8 rounded-full bg-themed-hover" />
                  <div className="flex-1 h-4 rounded bg-themed-hover" />
                  <div className="w-16 h-4 rounded bg-themed-hover" />
                </div>
              ))}
            </div>
          ) : empty ? (
            <div className="px-5 py-10 text-center">
              <Users className="w-10 h-10 mx-auto mb-3 text-themed-dim" />
              <p className="text-themed-muted text-sm">
                {view === "creators"
                  ? "No creators on the leaderboard yet."
                  : "No posted videos yet."}
              </p>
            </div>
          ) : view === "creators" ? (
            <div
              className={
                creatorRowDetail === "detailed" ? "overflow-x-auto" : ""
              }
            >
              <ul className="divide-y divide-themed">
                {creatorRowDetail === "detailed" && (
                  <li
                    className={`min-w-[680px] grid ${detailedGridCols(showMoney)} items-center gap-3 px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-themed-dim`}
                  >
                    <span />
                    <span />
                    <span>Creator</span>
                    <span>Accounts</span>
                    <span>Videos</span>
                    <span>Total Views</span>
                    {showMoney && <span>Total Paid</span>}
                  </li>
                )}
                {pagedRows.map((row, i) => {
                  const entry = row as CreatorEntry;
                  const href = creatorDetailHref
                    ? creatorDetailHref.replace(":creatorId", entry.creatorId)
                    : null;
                  const rowInner =
                    creatorRowDetail === "detailed" ? (
                      <CreatorRowDetailed entry={entry} showMoney={showMoney} />
                    ) : (
                      <CreatorRowCompact entry={entry} />
                    );
                  return (
                    <motion.li
                      key={entry.creatorId}
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: i * 0.03 }}
                    >
                      {href ? (
                        <button
                          type="button"
                          onClick={() => router.push(href)}
                          className="w-full text-left"
                        >
                          {rowInner}
                        </button>
                      ) : (
                        rowInner
                      )}
                    </motion.li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <ul className="divide-y divide-themed">
              {pagedRows.map((row, i) => {
                const v = row as VideoEntry;
                const inner = <VideoRow entry={v} />;
                return (
                  <motion.li
                    key={v.postId + v.platform}
                    initial={{ opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: i * 0.03 }}
                  >
                    {v.postUrl ? (
                      <a
                        href={v.postUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {inner}
                      </a>
                    ) : creatorDetailHref ? (
                      <button
                        type="button"
                        onClick={() =>
                          router.push(
                            creatorDetailHref.replace(
                              ":creatorId",
                              v.creatorId,
                            ),
                          )
                        }
                        className="w-full text-left"
                      >
                        {inner}
                      </button>
                    ) : (
                      inner
                    )}
                  </motion.li>
                );
              })}
            </ul>
          )}

          {showPagination && (
            <div className="px-5 py-3 border-t border-themed flex items-center justify-between">
              <p className="text-xs text-themed-dim">
                Page {page} of {totalPages} · {rows.length}{" "}
                {view === "creators" ? "creators" : "videos"}
              </p>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => scrollWindow("left")}
                  disabled={!canScrollLeft}
                  className="p-1.5 rounded-md border border-themed text-themed-muted hover:text-themed hover:bg-themed-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  aria-label="Previous pages"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                {visiblePages.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => gotoPage(p)}
                    className={
                      "min-w-[28px] px-2 py-1 rounded-md text-xs font-medium transition-colors " +
                      (p === page
                        ? "bg-themed-hover text-themed border border-themed"
                        : "text-themed-muted hover:text-themed hover:bg-themed-hover")
                    }
                    aria-current={p === page ? "page" : undefined}
                  >
                    {p}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => scrollWindow("right")}
                  disabled={!canScrollRight}
                  className="p-1.5 rounded-md border border-themed text-themed-muted hover:text-themed hover:bg-themed-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  aria-label="Next pages"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </motion.div>
  );
}

// ─── Row renderers ───────────────────────────────────────────────────────

function CreatorAvatar({ entry }: { entry: CreatorEntry }) {
  if (entry.image) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={entry.image}
        alt={entry.name ?? "Creator"}
        className="w-9 h-9 rounded-full object-cover"
      />
    );
  }
  return (
    <div className="w-9 h-9 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
      {(entry.name ?? "?")[0]?.toUpperCase()}
    </div>
  );
}

function CreatorRowCompact({ entry }: { entry: CreatorEntry }) {
  return (
    <div className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-themed-hover transition-colors text-left">
      <RankBadge rank={entry.rank} />
      <CreatorAvatar entry={entry} />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-themed truncate">
          {entry.name ?? "Unknown Creator"}
        </p>
        {entry.handles.length > 0 && (
          <div className="flex flex-wrap gap-1 mt-0.5">
            {entry.handles.slice(0, 3).map((h) => (
              <span
                key={`${h.platform}:${h.username}`}
                className="flex items-center gap-1 text-[11px] text-themed-dim"
              >
                <PlatformMark platform={h.platform} className="w-3 h-3" />@
                {h.username}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-col items-end">
        <div className="flex items-center gap-1 text-sm font-semibold text-themed tabular-nums">
          <Eye className="w-3.5 h-3.5 text-themed-dim" />
          {fmtViews(entry.totalViews)}
        </div>
        <span className="text-[11px] text-themed-dim tabular-nums">
          {entry.videoCount} {entry.videoCount === 1 ? "video" : "videos"}
        </span>
      </div>
    </div>
  );
}

function VideoRow({ entry }: { entry: VideoEntry }) {
  const caption =
    entry.caption?.trim() ||
    `${entry.platform === "TIKTOK" ? "TikTok" : "Instagram"} video`;
  const relTime = entry.postedAt
    ? new Date(entry.postedAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      })
    : "";
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-themed-hover transition-colors">
      <RankBadge rank={entry.rank} />
      {/* Thumbnail card (or gradient fallback) with platform badge */}
      <div className="relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border border-themed surface-secondary">
        {entry.thumbnail ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={entry.thumbnail}
            alt=""
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="h-full w-full flex items-center justify-center">
            <Video className="h-5 w-5 text-themed-dim" />
          </div>
        )}
        <div className="absolute bottom-1 right-1 rounded-md bg-black/70 px-1 py-0.5 text-white">
          <PlatformMark platform={entry.platform} className="w-3 h-3" />
        </div>
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-themed line-clamp-2">
          {caption}
        </p>
        <p className="mt-0.5 text-[11px] text-themed-dim truncate">
          {entry.creatorName ?? "Unknown Creator"} · {formatHandle(entry.username)}
          {relTime ? ` · ${relTime}` : ""}
        </p>
      </div>
      <div className="flex items-center gap-1 text-sm font-semibold text-themed shrink-0 tabular-nums">
        <Eye className="w-3.5 h-3.5 text-themed-dim" />
        {fmtViews(entry.views)}
      </div>
      {entry.postUrl && (
        <ExternalLink className="w-3.5 h-3.5 text-themed-dim shrink-0" />
      )}
    </div>
  );
}

function CreatorRowDetailed({
  entry,
  showMoney,
}: {
  entry: CreatorEntry;
  showMoney: boolean;
}) {
  return (
    <div
      className={`w-full min-w-[680px] grid ${detailedGridCols(showMoney)} items-center gap-3 px-4 py-2.5 hover:bg-themed-hover transition-colors text-left`}
    >
      <RankBadge rank={entry.rank} />
      <CreatorAvatar entry={entry} />
      <div className="min-w-0">
        <p className="text-sm font-medium text-themed truncate">
          {entry.name ?? "Unknown Creator"}
        </p>
      </div>
      <div className="flex items-center gap-1.5 text-xs text-themed-muted tabular-nums">
        <Users className="w-3 h-3 text-themed-dim" />
        {entry.accountCount}
      </div>
      <div className="flex items-center gap-1.5 text-sm text-themed tabular-nums">
        <Video className="w-3.5 h-3.5 text-themed-dim" />
        {entry.videoCount}
      </div>
      <div className="flex items-center gap-1.5 text-sm font-semibold text-themed tabular-nums">
        <Eye className="w-3.5 h-3.5 text-themed-dim" />
        {fmtViews(entry.totalViews)}
      </div>
      {showMoney && typeof entry.totalPaid === "number" && (
        <div className="flex items-center gap-1.5 text-sm text-themed tabular-nums">
          <DollarSign className="w-3.5 h-3.5 text-[var(--color-success)]" />
          {fmtMoney(entry.totalPaid)}
        </div>
      )}
    </div>
  );
}
