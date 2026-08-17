"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Interactive island for the public /marketplace directory. Hydrates from the
 * SSR-fetched first page, then refetches GET /api/marketplace/creators as the
 * viewer searches / filters / sorts / paginates. Filter state is mirrored into
 * the URL (replaceState, no navigation) so a filtered view is shareable.
 *
 * Brand shortlist: on mount it fetches GET /api/marketplace/saved/slugs once to
 * learn which cards this viewer (if a brand) has already saved — that endpoint
 * returns an empty set for a logged-out / non-brand viewer, so the toggle simply
 * shows no active state there. The Save toggle on each card is optimistic
 * (flips immediately, POST/DELETEs, reverts on failure); a 401/403 surfaces a
 * gentle "sign in as a brand" prompt rather than erroring. An "All / Saved" tab
 * swaps the grid to GET /api/marketplace/saved (the brand's shortlist).
 *
 * Provider-independent (no app Button / impersonation context) — it renders on
 * the public surface. Dark editorial styling to match the profile page.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { CreatorCard } from "./CreatorCard";
import { PlatformGlyph } from "./PlatformGlyph";
import type {
  MarketplaceDirectoryCard,
  MarketplaceDirectoryResult,
  MarketplacePlatform,
  MarketplaceSort,
} from "@/lib/marketplace/types";

const PLATFORMS: MarketplacePlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];
const SORTS: { value: MarketplaceSort; label: string }[] = [
  { value: "views", label: "Most views" },
  { value: "newest", label: "Newest" },
  { value: "followers", label: "Most followers" },
  { value: "videos", label: "Most videos" },
];

/** Which view the grid is showing — the full directory or the brand shortlist. */
type View = "all" | "saved";

export interface MarketplaceClientProps {
  initial: MarketplaceDirectoryResult;
  initialParams: {
    q: string;
    sort: MarketplaceSort;
    platform: MarketplacePlatform | null;
  };
}

function buildQuery(p: {
  q: string;
  sort: MarketplaceSort;
  platform: MarketplacePlatform | null;
  page: number;
}): string {
  const sp = new URLSearchParams();
  if (p.q.trim()) sp.set("q", p.q.trim());
  // "views" is the default sort — omit it from the URL (added only when the
  // user picks a non-default sort), so the canonical /marketplace URL is clean.
  if (p.sort !== "views") sp.set("sort", p.sort);
  if (p.platform) sp.set("platform", p.platform);
  if (p.page > 1) sp.set("page", String(p.page));
  return sp.toString();
}

export function MarketplaceClient({ initial, initialParams }: MarketplaceClientProps) {
  const [q, setQ] = useState(initialParams.q);
  const [debouncedQ, setDebouncedQ] = useState(initialParams.q);
  const [sort, setSort] = useState<MarketplaceSort>(initialParams.sort);
  const [platform, setPlatform] = useState<MarketplacePlatform | null>(
    initialParams.platform,
  );
  const [page, setPage] = useState(initial.page);
  const [data, setData] = useState<MarketplaceDirectoryResult>(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const firstRun = useRef(true);

  // Shortlist state.
  const [view, setView] = useState<View>("all");
  const [savedSlugs, setSavedSlugs] = useState<Set<string>>(new Set());
  const [savedCards, setSavedCards] = useState<MarketplaceDirectoryCard[]>([]);
  const [savedLoading, setSavedLoading] = useState(false);
  const [signInPrompt, setSignInPrompt] = useState(false);

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  // Reset to page 1 whenever a filter (not the page itself) changes.
  useEffect(() => {
    setPage(1);
  }, [debouncedQ, sort, platform]);

  const fetchPage = useCallback(
    async (signal: AbortSignal) => {
      setLoading(true);
      setError(false);
      try {
        const query = buildQuery({ q: debouncedQ, sort, platform, page });
        const res = await fetch(`/api/marketplace/creators?${query}`, { signal });
        if (!res.ok) throw new Error(String(res.status));
        const json = (await res.json()) as MarketplaceDirectoryResult;
        setData(json);
        if (typeof window !== "undefined") {
          const url = query ? `/marketplace?${query}` : "/marketplace";
          window.history.replaceState(null, "", url);
        }
      } catch (e) {
        if ((e as { name?: string }).name !== "AbortError") setError(true);
      } finally {
        setLoading(false);
      }
    },
    [debouncedQ, sort, platform, page],
  );

  useEffect(() => {
    // The SSR-provided first page is already correct on mount; skip the initial
    // refetch to avoid a redundant request + flash.
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const ctrl = new AbortController();
    void fetchPage(ctrl.signal);
    return () => ctrl.abort();
  }, [fetchPage]);

  // Hydrate which cards are already saved (empty for a non-brand viewer).
  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/marketplace/saved/slugs", {
          signal: ctrl.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as { slugs?: string[] };
        setSavedSlugs(new Set(json.slugs ?? []));
      } catch {
        // Logged-out / network — leave the saved set empty (no active state).
      }
    })();
    return () => ctrl.abort();
  }, []);

  // Load the shortlist when the "Saved" tab is opened (and after a toggle while
  // it's open, so a removal drops out of the list).
  const loadSaved = useCallback(async (signal?: AbortSignal) => {
    setSavedLoading(true);
    try {
      const res = await fetch("/api/marketplace/saved", { signal });
      if (res.status === 401 || res.status === 403) {
        setSignInPrompt(true);
        setView("all");
        return;
      }
      if (!res.ok) return;
      const json = (await res.json()) as { creators?: MarketplaceDirectoryCard[] };
      const creators = json.creators ?? [];
      setSavedCards(creators);
      setSavedSlugs(new Set(creators.map((c) => c.slug)));
    } catch {
      // Aborted / network — keep the prior shortlist.
    } finally {
      setSavedLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view !== "saved") return;
    const ctrl = new AbortController();
    void loadSaved(ctrl.signal);
    return () => ctrl.abort();
  }, [view, loadSaved]);

  /** Optimistic Save toggle: flip immediately, POST/DELETE, revert on failure. */
  const onToggleSave = useCallback(
    async (slug: string, nextSaved: boolean) => {
      setSignInPrompt(false);
      // Optimistic flip of the slug set.
      setSavedSlugs((prev) => {
        const next = new Set(prev);
        if (nextSaved) next.add(slug);
        else next.delete(slug);
        return next;
      });
      try {
        const res = await fetch("/api/marketplace/saved", {
          method: nextSaved ? "POST" : "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ slug }),
        });
        if (res.status === 401 || res.status === 403) {
          setSignInPrompt(true);
          throw new Error("unauthorized");
        }
        if (!res.ok) throw new Error(String(res.status));
        // Keep the shortlist tab in sync if it's the active view.
        if (view === "saved") void loadSaved();
      } catch {
        // Revert the optimistic flip.
        setSavedSlugs((prev) => {
          const next = new Set(prev);
          if (nextSaved) next.delete(slug);
          else next.add(slug);
          return next;
        });
      }
    },
    [view, loadSaved],
  );

  const totalPages = Math.max(1, Math.ceil(data.total / data.limit));
  const showingSaved = view === "saved";
  const gridCards = showingSaved ? savedCards : data.creators;
  const gridLoading = showingSaved ? savedLoading : loading;

  return (
    <div>
      {/* View tabs: All creators / Saved */}
      <div className="mb-5 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setView("all")}
          aria-pressed={view === "all"}
          className={`rounded-full border px-4 py-1.5 text-sm transition ${
            view === "all"
              ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
              : "border-themed text-themed-muted hover:border-themed"
          }`}
        >
          All creators
        </button>
        <button
          type="button"
          onClick={() => setView("saved")}
          aria-pressed={view === "saved"}
          className={`rounded-full border px-4 py-1.5 text-sm transition ${
            view === "saved"
              ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
              : "border-themed text-themed-muted hover:border-themed"
          }`}
        >
          Saved
        </button>
      </div>

      {signInPrompt && (
        <div
          role="status"
          className="mb-5 flex items-center justify-between gap-3 rounded-xl surface-secondary px-4 py-3 text-sm text-themed-muted"
        >
          <span>Sign in as a brand to save creators to a shortlist.</span>
          <a
            href="/login"
            className="shrink-0 rounded-full bg-[var(--color-primary)] px-3.5 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition hover:opacity-90"
          >
            Sign in
          </a>
        </div>
      )}

      {/* Filter bar (hidden on the Saved view — the shortlist isn't filtered) */}
      {!showingSaved && (
        <>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search creators, niches…"
              aria-label="Search creators"
              className="w-full rounded-full border border-themed surface-card px-5 py-2.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50 sm:max-w-xs"
            />
            <div className="flex items-center gap-2">
              <label htmlFor="mp-sort" className="sr-only">
                Sort creators
              </label>
              <Select value={sort || "__empty__"} onValueChange={(v) => setSort(v as MarketplaceSort)}>
                <SelectTrigger className="rounded-full border border-themed surface-card px-4 py-2.5 text-sm text-themed-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]/50" id="mp-sort">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>

                {SORTS.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
                              </SelectContent>
              </Select>
            </div>
          </div>

          {/* Platform pills */}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPlatform(null)}
              aria-pressed={platform === null}
              className={`rounded-full border px-4 py-1.5 text-sm transition ${
                platform === null
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "border-themed text-themed-muted hover:border-themed"
              }`}
            >
              All platforms
            </button>
            {PLATFORMS.map((p) => {
              const active = platform === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPlatform(active ? null : p)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-4 py-1.5 text-sm capitalize transition ${
                    active
                      ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                      : "border-themed text-themed-muted hover:border-themed"
                  }`}
                >
                  <PlatformGlyph platform={p} className="h-3.5 w-3.5" />
                  {p.toLowerCase()}
                </button>
              );
            })}
          </div>
        </>
      )}

      {/* Results */}
      <div className="mt-8" aria-live="polite" aria-busy={gridLoading}>
        {!showingSaved && error ? (
          <p className="py-16 text-center text-themed-muted">
            Something went wrong loading creators. Please try again.
          </p>
        ) : gridCards.length === 0 ? (
          <p className="py-16 text-center text-themed-muted">
            {showingSaved
              ? "You haven't saved any creators yet. Tap the bookmark on a card to start a shortlist."
              : debouncedQ || platform
                ? "No creators match those filters yet."
                : "No creators are listed yet — check back soon."}
          </p>
        ) : (
          <div
            className={`grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 ${
              gridLoading ? "opacity-60" : ""
            }`}
          >
            {gridCards.map((c) => (
              <CreatorCard
                key={c.slug}
                creator={c}
                saved={savedSlugs.has(c.slug)}
                onToggleSave={onToggleSave}
              />
            ))}
          </div>
        )}
      </div>

      {/* Pagination (directory view only) */}
      {!showingSaved && totalPages > 1 && (
        <nav
          className="mt-10 flex items-center justify-center gap-2"
          aria-label="Directory pages"
        >
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="rounded-full border border-themed px-4 py-1.5 text-sm text-themed-muted transition hover:border-themed disabled:cursor-not-allowed disabled:opacity-40"
          >
            ← Prev
          </button>
          <span className="px-3 font-mono text-sm tabular-nums text-themed-muted">
            {data.page} / {totalPages}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
            className="rounded-full border border-themed px-4 py-1.5 text-sm text-themed-muted transition hover:border-themed disabled:cursor-not-allowed disabled:opacity-40"
          >
            Next →
          </button>
        </nav>
      )}
    </div>
  );
}
