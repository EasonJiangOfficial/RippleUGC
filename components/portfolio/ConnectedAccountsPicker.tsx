"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useMemo, useState } from "react";
import { Check, Instagram, Music2, RefreshCw } from "lucide-react";
import {
  PORTFOLIO_VIDEO_CATEGORIES,
  type PortfolioVideoCategory,
} from "@/lib/portfolio/schema";
import { formatHandle } from "@/lib/platform-display";
import { SelectField } from "@/components/ui/SelectField";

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

/** Human-facing label per category (the one copy; FormSteps imports the options). */
const CATEGORY_LABELS: Record<PortfolioVideoCategory, string> = {
  NORMAL: "Normal",
  ENGAGEMENT: "Engagement",
  EXAMPLE: "Example UGC",
  WARMUP: "Warm-up",
};

/** The category dropdown's options; FormSteps' CategorySelect uses the same list. */
export const PORTFOLIO_CATEGORY_OPTIONS = PORTFOLIO_VIDEO_CATEGORIES.map((c) => ({
  value: c,
  label: CATEGORY_LABELS[c],
}));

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
      <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-4">
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          Use my connected accounts
        </p>
        <p className="mt-1.5 text-body-sm text-themed-muted">
          Sign in to your RippleUGC account and we&apos;ll auto-fill this
          section with your top-viewed videos. View counts keep updating on
          your live portfolio, no manual swaps needed.
        </p>
        <a
          href="/login?callbackUrl=%2Fportfolio-maker%2Fcreate"
          className="glass-button-primary mt-3 inline-flex h-9 items-center px-4 text-body-sm font-semibold"
        >
          Sign in to RippleUGC
        </a>
      </div>
    );
  }

  if (loadError) {
    return (
      <p className="text-body-sm text-themed-muted">
        Couldn&apos;t load your connected accounts. You can still add
        screenshots and clips manually below.
      </p>
    );
  }

  if (accounts === null) {
    return (
      <div className="flex items-center gap-2 text-body-sm text-themed-muted">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> Loading your connected
        accounts…
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <p className="text-body-sm text-themed-muted">
        No connected Instagram or TikTok accounts on your RippleUGC login yet.
        Connect one in the app, or add screenshots and clips manually below.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          Use my connected accounts
        </p>
        <p className="mt-1.5 text-body-sm text-themed-muted">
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
              className={`flex items-center gap-2.5 border p-2.5 text-left transition-[border-color,background-color,box-shadow] duration-state ease-state ${
                selected
                  ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                  : "border-[var(--input-border)] bg-[var(--surface)] hover:border-[var(--color-primary)]"
              }`}
            >
              {account.platform === "INSTAGRAM" ? (
                <Instagram className="h-4 w-4 shrink-0 text-themed-muted" />
              ) : (
                <Music2 className="h-4 w-4 shrink-0 text-themed-muted" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {formatHandle(account.username)}
                </span>
                <span className="block truncate text-body-sm text-themed-muted">
                  <span className="tabular-nums">
                    {account.postCount}
                  </span>{" "}
                  posts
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
        <div className="surface-card p-3">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            {previewLoading ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 shrink-0" />
            )}
            Your portfolio will showcase these top videos (auto-updates as
            views refresh):
          </p>
          {!previewLoading && preview.length === 0 && (
            <p className="mt-2 text-body-sm text-themed-muted">
              No synced videos with views yet on the selected accounts. Pick
              another account or add work manually below.
            </p>
          )}
          {preview.length > 0 && (
            <ul className="mt-2.5 space-y-1.5">
              {preview.map((item) => (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center gap-2 text-body-sm text-themed-muted"
                >
                  <span className="font-semibold tabular-nums text-themed">
                    {item.viewsDisplay}
                  </span>
                  <span>views</span>
                  <span className="truncate">
                    {item.brand ? `· ${item.brand}` : "· organic"}
                    {" · "}
                    {item.platform === "INSTAGRAM" ? "Instagram" : "TikTok"}
                  </span>
                  {onCategoryChange && (
                    <SelectField
                      value={categories?.[item.id] ?? "NORMAL"}
                      onValueChange={(v) =>
                        onCategoryChange(item.id, v as PortfolioVideoCategory)
                      }
                      aria-label={`Category for linked video ${item.id}`}
                      options={PORTFOLIO_CATEGORY_OPTIONS}
                      className="ml-auto w-auto"
                    />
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
