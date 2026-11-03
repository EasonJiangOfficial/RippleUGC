"use client";

/**
 * Visual-harness recreation of the popular-creator row from
 * `app/admin/components/AdminInspirationTab.tsx` (`PopularCreatorsView`),
 * branch `feat/popular-creator-manual-promote` (PR #1090), SHA c35e44d2 —
 * read READ-ONLY out of `.claude/worktrees/popular-promote`.
 *
 * This is a faithful copy of the row markup + Tailwind classes (source
 * lines ~1017-1220 at the read SHA above), rewired to take fixture props
 * instead of fetch/useState/useToast — every onClick below is inert. It is
 * NOT the live component: if that branch's row markup changes after this
 * harness was written, this copy will silently drift. Treat screenshots
 * from this file as "how the row looked at c35e44d2", and re-sync this file
 * (or delete it) once #1090 merges and the real component is reachable some
 * other way.
 *
 * The two dropdowns were re-synced to the live row's SelectField on
 * 2026-10-29 (the select sweep), so a review of that conversion through this
 * harness sees the control that ships.
 *
 * `popularState` and `formatLastScraped` below are copied verbatim (pure
 * functions, no state) from the same source file.
 */
import { RefreshCw, Star, Trash2, AlertCircle } from "lucide-react";
import { SelectField } from "@/components/ui/SelectField";
import type { HarnessAdminCreator } from "../fixtures/popular-creators";

const POPULAR_VIEW_THRESHOLD_DISPLAY = 10_000;

function popularState(c: HarnessAdminCreator): {
  label: string;
  title: string;
  className: string;
} {
  if (c.promotedByAdmin) {
    return {
      label: "Manual",
      title: `Manually promoted by an admin — overrides the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view requirement. Survives every sync; use "Auto" to hand it back to the threshold.`,
      className: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    };
  }
  if (c.excludedByAdmin) {
    return {
      label: "Excluded",
      title:
        "Removed from Popular by an admin. Permanent — never re-promotes on view count alone.",
      className: "bg-red-500/15 text-red-400 border-red-500/30",
    };
  }
  if (c.isPopular) {
    return {
      label: "Auto-qualified",
      title: `Best video has ${c.maxVideoViews.toLocaleString()} views — at or over the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view bar, so it promoted automatically.`,
      className: "bg-green-500/15 text-green-400 border-green-500/30",
    };
  }
  return {
    label: "Below bar",
    title: `Best video has ${c.maxVideoViews.toLocaleString()} views — under the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view bar. Use Promote to override.`,
    className: "surface-secondary text-themed/50 border-themed",
  };
}

function formatLastScraped(iso: string | null): string {
  if (!iso) return "never scraped";
  const date = new Date(iso);
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

export function PopularCreatorRow({
  c,
  niches,
  campaigns,
}: {
  c: HarnessAdminCreator;
  niches: { id: string; name: string }[];
  campaigns: { id: string; name: string; nicheName: string | null }[];
}) {
  return (
    <div className="surface-card rounded-lg px-3 py-2.5 space-y-1">
      <div className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={c.isPopular}
          onChange={() => {}}
          className="w-4 h-4 accent-blue-600"
        />
        <div className="flex-1 min-w-0">
          <span className="text-sm font-medium text-themed">
            @{c.username}
          </span>
          {c.source === "PLATFORM" && (
            <span
              className="ml-2 inline-flex items-center rounded-full bg-blue-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-400 border border-blue-500/30"
              title="Auto-joined from a creator's own connected social account. (Externally-curated rows have no chip.)"
            >
              Connected
            </span>
          )}
          {(() => {
            const s = popularState(c);
            return (
              <span
                className={`ml-2 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${s.className}`}
                title={s.title}
              >
                {s.label}
              </span>
            );
          })()}
          <span className="ml-2 text-xs text-themed/40">
            {c.platform} · {c.videoCount} videos ·{" "}
            <span
              className="tabular-nums"
              title="Best single video's view count — what the 10,000-view auto-promotion bar is measured against."
            >
              {c.maxVideoViews.toLocaleString()} top views
            </span>{" "}
            · {formatLastScraped(c.lastScrapedAt)}
            {c.derivedCampaignName ? (
              <>
                {" "}
                ·{" "}
                <span
                  className="text-blue-400/80"
                  title="Auto-assigned from master campaign group inspiration sync"
                >
                  {c.derivedCampaignName}
                </span>
              </>
            ) : null}
          </span>
        </div>
        {/* The dropdowns as the live row now draws them (owner 2026-10-29:
            native <select>s moved to SelectField; AdminInspirationTab). */}
        {campaigns.length > 0 && (
          <SelectField
            value={
              c.popularCampaignId &&
              campaigns.some((cp) => cp.id === c.popularCampaignId)
                ? c.popularCampaignId
                : ""
            }
            onValueChange={() => {}}
            aria-label="UGC deal"
            title="Assign a UGC deal (sets niche from it) or No UGC deal to clear: they stay popular under their niche"
            className="w-auto max-w-[14rem]"
            options={[
              { value: "", label: "No UGC deal" },
              ...campaigns.map((cp) => ({ value: cp.id, label: cp.name })),
            ]}
          />
        )}
        <SelectField
          value={c.popularNicheId ?? ""}
          onValueChange={() => {}}
          aria-label="Niche"
          title={
            !c.popularNicheId && c.derivedNicheId
              ? "Niche auto-derived from the UGC deal this creator inspires. Pick a niche to override."
              : undefined
          }
          className={`w-auto max-w-[14rem] ${
            !c.popularNicheId && c.derivedNicheId
              ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
              : ""
          }`}
          options={[
            {
              value: "",
              label:
                !c.popularNicheId && c.derivedNicheId
                  ? `Auto: ${
                      niches.find((n) => n.id === c.derivedNicheId)?.name ??
                      "UGC deal niche"
                    }`
                  : "No niche",
            },
            ...niches.map((n) => ({ value: n.id, label: n.name })),
          ]}
        />
        <button
          type="button"
          className="text-themed/40 hover:text-blue-400 disabled:opacity-40"
          title="Scrape now (enqueues a background job)"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
        {!c.isPopular && (
          <button
            type="button"
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-amber-400/90 hover:text-amber-300 hover:bg-amber-500/10 disabled:opacity-40"
            title={`Promote to Popular now — overrides the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view requirement. Durable: the next sync won't undo it.`}
          >
            <Star className="w-3.5 h-3.5" />
            Promote
          </button>
        )}
        {(c.promotedByAdmin || c.excludedByAdmin) && (
          <button
            type="button"
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-themed/50 hover:text-blue-400 hover:bg-blue-500/10 disabled:opacity-40"
            title={`Clear the manual override and let the ${POPULAR_VIEW_THRESHOLD_DISPLAY.toLocaleString()}-view rule decide again.`}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Clear override
          </button>
        )}
        {c.isPopular && (
          <button
            type="button"
            className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-red-400/80 hover:text-red-300 hover:bg-red-500/10 disabled:opacity-40"
            title="Remove from the popular creators list on the Inspiration page. Durable — it won't re-promote on views alone."
          >
            <Trash2 className="w-3.5 h-3.5" />
            Remove
          </button>
        )}
      </div>
      {c.scrapeError && (
        <p
          className="flex items-start gap-1.5 text-[11px] text-red-400 pl-7"
          title={c.scrapeError}
        >
          <AlertCircle className="w-3 h-3 mt-0.5 shrink-0" />
          <span className="truncate">{c.scrapeError}</span>
        </p>
      )}
    </div>
  );
}
