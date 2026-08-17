"use client";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useMemo, useState } from "react";
import { Check, Instagram, Music2, RefreshCw } from "lucide-react";
import {
  PORTFOLIO_VIDEO_CATEGORIES,
  type PortfolioVideoCategory,
} from "@/lib/portfolio/schema";

/**
 * "Use my connected accounts" — the live Example-UGC affordance.
 *
 * Lists the signed-in creator's connected Instagram + TikTok accounts
 * (GET /api/portfolio/connected/accounts). Selecting accounts:
 *   - persists the SELECTION on the portfolio at submit (account ids +
 *     live flag — never a frozen copy of the videos), and
 *   - previews the exact top-video pick (GET .../top-videos) the portfolio
 *     will show, so the creator sees what brands/views will appear.
 *
 * Signed-out visitors get a sign-in prompt; the manual upload path stays
 * fully usable either way.
 */

interface ConnectedAccount {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  postCount: number;
  brandName: string | null;
  campaignName: string | null;
}

interface PreviewItem {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  brand: string | null;
  viewsDisplay: string;
  thumbnailUrl: string;
}

interface ConnectedAccountsPickerProps {
  selectedIds: string[];
  onChange: (next: string[]) => void;
  max: number;
  /**
   * Per-video showcase categories, keyed by PlatformPost id (the preview
   * item's `id`). Absent / NORMAL entries mean the default Normal showcase.
   * Optional so existing callers (and the signed-out / no-account paths)
   * stay unaffected.
   */
  categories?: Record<string, PortfolioVideoCategory>;
  /** Set a single linked video's category (NORMAL clears the override). */
  onCategoryChange?: (postId: string, next: PortfolioVideoCategory) => void;
}

/** Human-facing label per category (mirrors FormSteps). */
const CATEGORY_LABELS: Record<PortfolioVideoCategory, string> = {
  NORMAL: "Normal",
  ENGAGEMENT: "Engagement",
  EXAMPLE: "Example UGC",
  WARMUP: "Warm-up",
};

export function ConnectedAccountsPicker({
  selectedIds,
  onChange,
  max,
  categories,
  onCategoryChange,
}: ConnectedAccountsPickerProps) {
  const [accounts, setAccounts] = useState<ConnectedAccount[] | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [preview, setPreview] = useState<PreviewItem[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/portfolio/connected/accounts")
      .then(async (r) => {
        if (cancelled) return;
        if (r.status === 401) {
          setSignedOut(true);
          return;
        }
        if (!r.ok) {
          setLoadError(true);
          return;
        }
        const data = (await r.json()) as { accounts?: ConnectedAccount[] };
        if (!cancelled) setAccounts(data.accounts ?? []);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedKey = useMemo(
    () => [...selectedIds].sort().join(","),
    [selectedIds],
  );

  // Preview the pick whenever the selection changes.
  useEffect(() => {
    if (!selectedKey) {
      setPreview([]);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    fetch(
      `/api/portfolio/connected/top-videos?accountIds=${encodeURIComponent(selectedKey)}`,
    )
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((data: { items?: PreviewItem[] }) => {
        if (cancelled) return;
        setPreview(data.items ?? []);
        setPreviewLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setPreview([]);
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKey]);

  const toggle = (id: string): void => {
    if (selectedIds.includes(id)) {
      onChange(selectedIds.filter((x) => x !== id));
      return;
    }
    if (selectedIds.length >= max) return;
    onChange([...selectedIds, id]);
  };

  if (signedOut) {
    return (
      <div className="rounded-lg border border-dashed border-[var(--input-border)] bg-[var(--surface)] p-4 text-sm text-[var(--glass-text-muted)]">
        <p className="font-medium text-[var(--foreground)]">
          Use my connected accounts
        </p>
        <p className="mt-1 text-xs">
          Sign in to your RippleUGC account and we&apos;ll auto-fill this
          section with your top-viewed videos. View counts keep updating on
          your live portfolio, no manual swaps needed.
        </p>
        <a
          href="/login?callbackUrl=%2Fportfolio-maker%2Fcreate"
          className="mt-3 inline-block rounded-lg bg-[var(--color-primary)] px-4 py-2 text-xs font-semibold text-[var(--color-primary-foreground)] transition hover:bg-[var(--color-primary-hover)]"
        >
          Sign in to RippleUGC
        </a>
      </div>
    );
  }

  if (loadError) {
    return (
      <p className="text-xs text-[var(--glass-text-muted)]">
        Couldn&apos;t load your connected accounts. You can still add
        screenshots and clips manually below.
      </p>
    );
  }

  if (accounts === null) {
    return (
      <div className="flex items-center gap-2 text-xs text-[var(--glass-text-muted)]">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> Loading your connected
        accounts…
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <p className="text-xs text-[var(--glass-text-muted)]">
        No connected Instagram or TikTok accounts on your RippleUGC login yet.
        Connect one in the app, or add screenshots and clips manually below.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">Use my connected accounts</p>
        <p className="mt-0.5 text-xs text-[var(--glass-text-muted)]">
          We&apos;ll showcase your top-viewed videos across your brands and
          keep the view counts fresh on your live portfolio. No manual
          swaps, no stale numbers.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {accounts.map((account) => {
          const selected = selectedIds.includes(account.id);
          return (
            <button
              key={account.id}
              type="button"
              onClick={() => toggle(account.id)}
              aria-pressed={selected}
              className={`flex items-center gap-2.5 rounded-lg border p-2.5 text-left transition ${
                selected
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/10"
                  : "border-[var(--input-border)] bg-[var(--surface)] hover:border-[var(--color-primary)]"
              }`}
            >
              {account.platform === "INSTAGRAM" ? (
                <Instagram className="h-4 w-4 shrink-0 text-[var(--glass-text-muted)]" />
              ) : (
                <Music2 className="h-4 w-4 shrink-0 text-[var(--glass-text-muted)]" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  @{account.username}
                </span>
                <span className="block truncate text-xs text-[var(--glass-text-muted)]">
                  {account.postCount} posts
                  {account.brandName ? ` · ${account.brandName}` : ""}
                </span>
              </span>
              {selected && (
                <Check className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
              )}
            </button>
          );
        })}
      </div>

      {selectedIds.length > 0 && (
        <div className="rounded-lg border border-[var(--input-border)] bg-[var(--surface)] p-3">
          <p className="flex items-center gap-1.5 text-xs font-medium text-[var(--glass-text-muted)]">
            {previewLoading ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Your portfolio will showcase these top videos (auto-updates as
            views refresh):
          </p>
          {!previewLoading && preview.length === 0 && (
            <p className="mt-2 text-xs text-[var(--glass-text-muted)]">
              No synced videos with views yet on the selected accounts. Pick
              another account or add work manually below.
            </p>
          )}
          {preview.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {preview.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-2 text-xs text-[var(--glass-text-muted)]"
                >
                  <span className="font-mono font-semibold text-[var(--foreground)]">
                    {item.viewsDisplay}
                  </span>
                  <span>views</span>
                  <span className="truncate">
                    {item.brand ? `· ${item.brand}` : "· organic"}
                    {" · "}
                    {item.platform === "INSTAGRAM" ? "Instagram" : "TikTok"}
                  </span>
                  {onCategoryChange && (
                    <Select value={(categories?.[item.id] ?? "NORMAL") || "__empty__"} onValueChange={(v) =>
                        onCategoryChange(
                          item.id,
                          v as PortfolioVideoCategory,
                        )}>
                      <SelectTrigger className="ml-auto rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-2 py-1 text-xs" aria-label={`Category for linked video ${item.id}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>

                      {PORTFOLIO_VIDEO_CATEGORIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {CATEGORY_LABELS[c]}
                        </SelectItem>
                      ))}
                                          </SelectContent>
                    </Select>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
