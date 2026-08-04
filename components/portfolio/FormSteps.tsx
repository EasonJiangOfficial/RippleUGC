"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, ImageOff, Link2Off, Plus, Search, Trash2 } from "lucide-react";
import { AssetUploader } from "@/components/portfolio/AssetUploader";
import { HexColorInput } from "@/components/ui/HexColorInput";
import { ConnectedAccountsPicker } from "@/components/portfolio/ConnectedAccountsPicker";
import { DetectedBrands } from "@/components/portfolio/DetectedBrands";
import { TextField, TextAreaField, TagInput } from "@/components/portfolio/FormFields";
import {
  PORTFOLIO_LIMITS,
  EXAMPLE_VIDEO_MAX_BYTES,
  PORTFOLIO_VIDEO_CATEGORIES,
  type PortfolioVideoCategory,
} from "@/lib/portfolio/schema";
import {
  attachEntryToLibrary,
  convertEntryToCustom,
  filterLibrary,
  findLibraryMatch,
  isDuplicateName,
  isLibraryMatched,
  libraryBrandToEntry,
  type LibraryBrand,
} from "@/lib/portfolio/brand-selector";
import type { PortfolioDraft } from "@/components/portfolio/usePortfolioDraft";

/**
 * Individual step bodies for the portfolio FormStepper. Each step receives the
 * current draft and an `update` patch fn — all state lives in the parent.
 */
export interface StepProps {
  draft: PortfolioDraft;
  update: (patch: PortfolioDraft) => void;
  errors: Record<string, string>;
  /**
   * The form is editing an already-published portfolio. Identity fields that
   * define the live URL (email, subdomain) are locked — the server pins them
   * to the existing portfolio so an edit can never orphan the deployed site.
   */
  editMode?: boolean;
}

// ─── Local chrome (V2.1 tokens) ──────────────────────────────────────────────
//
// Four steps had grown byte-identical "dashed add-row" buttons and a dozen
// copies of the same hand-rolled `rounded-lg border … bg-[var(--input-bg)]`
// input class string. Both are consolidated here: `INPUT` is the flat input
// skin (`.glass-input` — raised bg, 1px load-bearing border, radius 0, accent
// focus ring, the same skin `ui/Input` renders) and `AddRowButton` is the one
// add affordance.

/**
 * Flat input skin for the bare `<input>`/`<select>`/`<textarea>` controls in
 * these steps.
 *
 * `min-w-0` is load-bearing, not cosmetic: every one of these sits in a
 * `flex` row as `flex-1`, and a flex item's default `min-width: auto` refuses
 * to shrink below its intrinsic width. At 390px that pushed the row's delete
 * button 36px past the card's right edge (measured). Fixing it here fixes all
 * five rows at once; on a non-flex parent `min-width: 0` is a no-op.
 */
const INPUT = "glass-input min-w-0 px-3 py-2 text-sm";

/** Section label — micro-caps mono in muted, per the spec's label style. */
const SECTION_LABEL = "font-mono text-micro uppercase text-themed-muted";

/** Icon-only destructive control (remove a row). Never compresses. */
const ROW_ACTION =
  "shrink-0 p-2 text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-danger)]";

function AddRowButton({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center justify-center gap-2 border border-dashed border-[var(--border-strong)] py-2.5 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] disabled:opacity-50 disabled:hover:border-[var(--border-strong)] disabled:hover:text-themed-muted"
    >
      {children}
    </button>
  );
}

// ─── Video category selector (showcase grouping) ─────────────────────────────

/**
 * Human-facing label for each showcase category. PURELY a portfolio-display
 * concept — NOT tied to the app's engagement-bot / warm-up features.
 */
const CATEGORY_LABELS: Record<PortfolioVideoCategory, string> = {
  NORMAL: "Normal",
  ENGAGEMENT: "Engagement",
  EXAMPLE: "Example UGC",
  WARMUP: "Warm-up",
};

/**
 * Small dropdown to sort a showcase video into a category. Defaults to Normal.
 * Shared by manual screenshots, manual clips, and linked-account videos.
 */
function CategorySelect({
  value,
  onChange,
  ariaLabel,
}: {
  value: PortfolioVideoCategory;
  onChange: (next: PortfolioVideoCategory) => void;
  ariaLabel: string;
}) {
  return (
    <label className="flex items-center gap-1.5 text-body-sm text-themed-muted">
      <span className="shrink-0">Category</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as PortfolioVideoCategory)}
        aria-label={ariaLabel}
        className="glass-input px-2 py-2 text-sm"
      >
        {PORTFOLIO_VIDEO_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {CATEGORY_LABELS[c]}
          </option>
        ))}
      </select>
    </label>
  );
}

// ─── Step 1: Identity ────────────────────────────────────────────────────────

export function IdentityStep({ draft, update, errors, editMode }: StepProps) {
  return (
    <div className="space-y-4">
      <TextField
        label="Email"
        type="email"
        value={draft.email ?? ""}
        onChange={(v) => update({ email: v })}
        placeholder="you@example.com"
        error={errors.email}
        disabled={editMode}
        hint={
          editMode
            ? "Locked — this is the email your manage link belongs to."
            : "We'll email you a private link to manage your portfolio."
        }
      />
      <TextField
        label="Display name"
        value={draft.displayName ?? ""}
        onChange={(v) => update({ displayName: v })}
        placeholder="Jane Creator"
        error={errors.displayName}
        maxLength={80}
      />
      <TextField
        label="Subdomain"
        value={draft.preferredSlug ?? ""}
        onChange={(v) =>
          update({
            preferredSlug: v.toLowerCase().replace(/[^a-z0-9-]/g, ""),
          })
        }
        placeholder="janecreator"
        error={errors.preferredSlug}
        disabled={editMode}
        hint={
          editMode
            ? `Locked — your live site stays at ${draft.preferredSlug || "yourname"}.rippleugc.com.`
            : `Your site: ${draft.preferredSlug || "yourname"}.rippleugc.com`
        }
        maxLength={40}
      />
      <TextField
        label="Tagline (optional)"
        value={draft.tagline ?? ""}
        onChange={(v) => update({ tagline: v })}
        placeholder="UGC creator for beauty & wellness brands"
        maxLength={160}
      />
      <TextAreaField
        label="Short bio (optional)"
        value={draft.bio ?? ""}
        onChange={(v) => update({ bio: v })}
        placeholder="Tell brands who you are and what you create."
        maxLength={1200}
      />
      <TextField
        label="Location (optional)"
        value={draft.location ?? ""}
        onChange={(v) => update({ location: v })}
        placeholder="Los Angeles, CA"
        maxLength={120}
      />
    </div>
  );
}

// ─── Step 2: Photos ──────────────────────────────────────────────────────────

export function PhotosStep({ draft, update }: StepProps) {
  return (
    <div className="space-y-6">
      <AssetUploader
        label="Profile photo"
        single
        max={1}
        value={draft.profilePic ? [draft.profilePic] : []}
        onChange={(next) => update({ profilePic: next[0] })}
      />
      <AssetUploader
        label="Lifestyle photos (optional)"
        max={PORTFOLIO_LIMITS.maxLifestylePhotos}
        value={draft.lifestylePhotos ?? []}
        onChange={(next) => update({ lifestylePhotos: next })}
      />
      <AssetUploader
        label="Hero background (optional)"
        single
        max={1}
        value={draft.heroBackground ? [draft.heroBackground] : []}
        onChange={(next) => update({ heroBackground: next[0] })}
      />
    </div>
  );
}

// ─── Step 3: Niches ──────────────────────────────────────────────────────────

export function NichesStep({ draft, update, errors }: StepProps) {
  return (
    <TagInput
      label="Your niches"
      values={draft.niches ?? []}
      onChange={(next) => update({ niches: next })}
      placeholder="beauty, fitness, tech…"
      max={PORTFOLIO_LIMITS.maxNiches}
      error={errors.niches}
    />
  );
}

// ─── Step 4: Handles ─────────────────────────────────────────────────────────

const PLATFORMS = ["TIKTOK", "INSTAGRAM", "YOUTUBE", "OTHER"] as const;

export function HandlesStep({ draft, update, errors }: StepProps) {
  const handles = draft.handles ?? [];
  const setHandle = (idx: number, patch: Partial<(typeof handles)[number]>) => {
    update({
      handles: handles.map((h, i) => (i === idx ? { ...h, ...patch } : h)),
    });
  };
  return (
    <div className="space-y-3">
      {handles.map((h, idx) => (
        <div key={idx} className="surface-card p-3">
          <div className="flex gap-2">
            <select
              value={h.platform}
              aria-label={`Platform for handle ${idx + 1}`}
              onChange={(e) =>
                setHandle(idx, {
                  platform: e.target.value as (typeof PLATFORMS)[number],
                })
              }
              className="glass-input min-w-0 shrink-0 px-2 py-2 text-sm"
            >
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <input
              value={h.handle}
              onChange={(e) => setHandle(idx, { handle: e.target.value })}
              placeholder="@handle"
              aria-label={`Handle ${idx + 1}`}
              className={`flex-1 font-mono ${INPUT}`}
            />
            <button
              type="button"
              aria-label={`Remove handle ${idx + 1}`}
              onClick={() =>
                update({ handles: handles.filter((_, i) => i !== idx) })
              }
              className={ROW_ACTION}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <input
            value={h.followers ?? ""}
            onChange={(e) =>
              setHandle(idx, {
                followers: e.target.value
                  ? Number(e.target.value.replace(/\D/g, ""))
                  : undefined,
              })
            }
            placeholder="Follower count (optional)"
            aria-label={`Follower count for handle ${idx + 1}`}
            inputMode="numeric"
            className={`mt-2 w-full font-mono tabular-nums ${INPUT}`}
          />
        </div>
      ))}
      {handles.length < PORTFOLIO_LIMITS.maxHandles && (
        <AddRowButton
          onClick={() =>
            update({
              handles: [...handles, { platform: "TIKTOK", handle: "" }],
            })
          }
        >
          <Plus className="h-4 w-4" /> Add handle
        </AddRowButton>
      )}
      {errors.handles && (
        <p className="text-body-sm text-[var(--color-danger)]">
          {errors.handles}
        </p>
      )}
    </div>
  );
}

// ─── Step 5: Metrics + screenshots ───────────────────────────────────────────

export function MetricsStep({ draft, update }: StepProps) {
  const metrics = draft.metrics ?? [];
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className={SECTION_LABEL}>Highlight metrics (optional)</p>
        {metrics.map((m, idx) => (
          <div key={idx} className="flex gap-2">
            <input
              value={m.label}
              onChange={(e) =>
                update({
                  metrics: metrics.map((x, i) =>
                    i === idx ? { ...x, label: e.target.value } : x,
                  ),
                })
              }
              placeholder="Total views"
              aria-label={`Metric ${idx + 1} label`}
              className={`flex-1 ${INPUT}`}
            />
            <input
              value={m.value}
              onChange={(e) =>
                update({
                  metrics: metrics.map((x, i) =>
                    i === idx ? { ...x, value: e.target.value } : x,
                  ),
                })
              }
              placeholder="12.4M"
              aria-label={`Metric ${idx + 1} value`}
              className={`w-28 font-mono tabular-nums ${INPUT}`}
            />
            <button
              type="button"
              aria-label={`Remove metric ${idx + 1}`}
              onClick={() =>
                update({ metrics: metrics.filter((_, i) => i !== idx) })
              }
              className={ROW_ACTION}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        {metrics.length < 12 && (
          <AddRowButton
            onClick={() =>
              update({ metrics: [...metrics, { label: "", value: "" }] })
            }
          >
            <Plus className="h-4 w-4" /> Add metric
          </AddRowButton>
        )}
      </div>
      <AssetUploader
        label="Analytics screenshots (optional)"
        max={PORTFOLIO_LIMITS.maxMetricScreenshots}
        value={draft.metricScreenshots ?? []}
        onChange={(next) => update({ metricScreenshots: next })}
      />
    </div>
  );
}

// ─── Step 6: Example UGC (viral screenshots + per-image brand & view count) ──
//
// Replaces the legacy "Featured work videos" step. UGC creator portfolios
// researched all show their best work as proof IMAGES with per-image view
// counts, not embedded social posts. Each screenshot can optionally carry the
// brand it was made for (BrandBreakdown derives per-brand result rows from
// these) and a verbatim view-count display string.
//
// Form state: each entry stays a regular `AssetRef` from the uploader — the
// `brand` and `viewCount` fields ride along on the asset record and are
// re-set by this step's per-item inputs. The schema (lib/portfolio/schema.ts)
// accepts both as optional strings on every assetRefSchema entry; only this
// step's UI surfaces them.

export function ViralStep({ draft, update }: StepProps) {
  const screenshots = draft.viralScreenshots ?? [];
  const videos = draft.exampleVideos ?? [];

  // Apply a brand/viewCount patch to one item in an asset list, normalising
  // empty strings back to `undefined` so the brief never carries blanks.
  // Shared by the screenshot and video detail rows.
  const patchMeta = <T extends { brand?: string; viewCount?: string }>(
    list: T[],
    idx: number,
    patch: { brand?: string; viewCount?: string },
  ): T[] =>
    list.map((item, i) =>
      i === idx
        ? {
            ...item,
            brand:
              patch.brand !== undefined
                ? patch.brand.trim()
                  ? patch.brand
                  : undefined
                : item.brand,
            viewCount:
              patch.viewCount !== undefined
                ? patch.viewCount.trim()
                  ? patch.viewCount
                  : undefined
                : item.viewCount,
          }
        : item,
    );

  const patchScreenshot = (
    idx: number,
    patch: { brand?: string; viewCount?: string },
  ): void => {
    update({ viralScreenshots: patchMeta(screenshots, idx, patch) });
  };

  const patchVideo = (
    idx: number,
    patch: { brand?: string; viewCount?: string },
  ): void => {
    update({ exampleVideos: patchMeta(videos, idx, patch) });
  };

  // Set a showcase category on one item. NORMAL is the default ⇒ stored as
  // `undefined` (omitted) so an un-categorized portfolio's brief stays
  // byte-identical to the pre-categorization shape.
  const setCategory = <T extends { category?: PortfolioVideoCategory }>(
    list: T[],
    idx: number,
    next: PortfolioVideoCategory,
  ): T[] =>
    list.map((item, i) =>
      i === idx
        ? { ...item, category: next === "NORMAL" ? undefined : next }
        : item,
    );

  return (
    <div className="space-y-4">
      {/* Live path — connected Instagram/TikTok accounts auto-fill the
          showcase with top-viewed videos that keep updating after deploy.
          Additive: the manual uploaders below stay fully usable (externally
          posted work, creators without a Ripple login, etc.). */}
      <ConnectedAccountsPicker
        selectedIds={draft.liveExamples?.accountIds ?? []}
        onChange={(next) =>
          update({
            liveExamples:
              next.length > 0
                ? {
                    accountIds: next,
                    // Preserve any per-video categories already chosen.
                    ...(draft.liveExamples?.categories
                      ? { categories: draft.liveExamples.categories }
                      : {}),
                  }
                : undefined,
          })
        }
        categories={draft.liveExamples?.categories}
        onCategoryChange={(postId, next) => {
          // Immutable update of the postId→category map. NORMAL is the default,
          // so it CLEARS the override (keeps the stored map minimal + the brief
          // byte-identical when nothing non-default remains).
          const current = draft.liveExamples;
          if (!current) return; // no selection yet → nothing to categorize
          const nextCategories: Record<string, PortfolioVideoCategory> = {
            ...(current.categories ?? {}),
          };
          if (next === "NORMAL") {
            delete nextCategories[postId];
          } else {
            nextCategories[postId] = next;
          }
          update({
            liveExamples: {
              accountIds: current.accountIds,
              ...(Object.keys(nextCategories).length > 0
                ? { categories: nextCategories }
                : {}),
            },
          });
        }}
        max={PORTFOLIO_LIMITS.maxLiveExampleAccounts}
      />

      <div>
        <p className={SECTION_LABEL}>Your best work</p>
        <p className="mt-1 text-body-sm text-themed-muted">
          Add screenshots and/or short video clips of your standout content.
          Tag each one with the brand it was made for (optional) and its
          organic view count (optional). Both render as captions on your
          portfolio, mixed into one showcase grid.
        </p>
      </div>

      <AssetUploader
        label="Screenshots"
        max={PORTFOLIO_LIMITS.maxViralScreenshots}
        value={screenshots}
        onChange={(next) => update({ viralScreenshots: next })}
      />

      {screenshots.length > 0 && (
        <div className="space-y-2">
          <p className={SECTION_LABEL}>Per-screenshot details (optional)</p>
          {screenshots.map((shot, idx) => {
            // Show a short identifier so creators can match the row to the
            // thumbnail — the asset path's tail is the closest thing to a
            // filename we have at this layer.
            const idTail =
              shot.storagePath.split("/").pop()?.slice(0, 18) ??
              `Screenshot ${idx + 1}`;
            return (
              <div key={shot.storagePath} className="surface-card space-y-2 p-3">
                <p className="font-mono text-mono-data text-themed-dim">
                  {idTail}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    value={shot.brand ?? ""}
                    onChange={(e) =>
                      patchScreenshot(idx, { brand: e.target.value })
                    }
                    placeholder="Brand (optional)"
                    aria-label={`Brand for screenshot ${idx + 1}`}
                    maxLength={80}
                    className={`flex-1 ${INPUT}`}
                  />
                  <input
                    value={shot.viewCount ?? ""}
                    onChange={(e) =>
                      patchScreenshot(idx, { viewCount: e.target.value })
                    }
                    placeholder="Views, e.g. 880k+"
                    aria-label={`View count for screenshot ${idx + 1}`}
                    maxLength={32}
                    className={`w-full font-mono tabular-nums sm:w-36 ${INPUT}`}
                  />
                </div>
                <CategorySelect
                  value={shot.category ?? "NORMAL"}
                  onChange={(next) =>
                    update({
                      viralScreenshots: setCategory(screenshots, idx, next),
                    })
                  }
                  ariaLabel={`Category for screenshot ${idx + 1}`}
                />
              </div>
            );
          })}
        </div>
      )}

      <AssetUploader
        label="Video clips"
        max={PORTFOLIO_LIMITS.maxExampleVideos}
        value={videos}
        onChange={(next) => update({ exampleVideos: next })}
        accept="video/mp4,video/quicktime,video/webm"
        maxBytes={EXAMPLE_VIDEO_MAX_BYTES}
        hint="MP4, MOV or WebM up to 100 MB. Short, compressed clips load fastest"
        noun="video"
      />

      {videos.length > 0 && (
        <div className="space-y-2">
          <p className={SECTION_LABEL}>Per-video details (optional)</p>
          {videos.map((clip, idx) => {
            const idTail =
              clip.storagePath.split("/").pop()?.slice(0, 18) ??
              `Video ${idx + 1}`;
            return (
              <div key={clip.storagePath} className="surface-card space-y-2 p-3">
                <p className="font-mono text-mono-data text-themed-dim">
                  {idTail}
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    value={clip.brand ?? ""}
                    onChange={(e) =>
                      patchVideo(idx, { brand: e.target.value })
                    }
                    placeholder="Brand (optional)"
                    aria-label={`Brand for video ${idx + 1}`}
                    maxLength={80}
                    className={`flex-1 ${INPUT}`}
                  />
                  <input
                    value={clip.viewCount ?? ""}
                    onChange={(e) =>
                      patchVideo(idx, { viewCount: e.target.value })
                    }
                    placeholder="Views, e.g. 880k+"
                    aria-label={`View count for video ${idx + 1}`}
                    maxLength={32}
                    className={`w-full font-mono tabular-nums sm:w-36 ${INPUT}`}
                  />
                </div>
                <CategorySelect
                  value={clip.category ?? "NORMAL"}
                  onChange={(next) =>
                    update({
                      exampleVideos: setCategory(videos, idx, next),
                    })
                  }
                  ariaLabel={`Category for video ${idx + 1}`}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Step 8: Brands ──────────────────────────────────────────────────────────

/**
 * Brand-library aware picker. Two paths are supported:
 *
 *   1. Pick from the admin-managed library — a searchable grid of logo chips
 *      backed by `GET /api/portfolio/brands`. Selecting a chip locks the entry
 *      to that `brandId` so the worker uses the vetted admin logo.
 *
 *   2. Add a custom brand — the creator types a name and uploads their own
 *      logo. On submit, the server's auto-ingest creates a USER_SUBMITTED
 *      PortfolioBrand row that the admin can later approve / dedupe.
 */
export function BrandsStep({ draft, update }: StepProps) {
  const brands = draft.brands ?? [];
  const [library, setLibrary] = useState<LibraryBrand[]>([]);
  const [libraryLoaded, setLibraryLoaded] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/portfolio/brands")
      .then((r) => (r.ok ? r.json() : { brands: [] }))
      .then((d: { brands?: LibraryBrand[] }) => {
        if (cancelled) return;
        setLibrary(d.brands ?? []);
        setLibraryLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setLibrary([]);
        setLibraryLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedIds = useMemo(
    () =>
      brands
        .map((b) => b.brandId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    [brands],
  );

  const filteredLibrary = useMemo(
    () => filterLibrary(library, query, selectedIds),
    [library, query, selectedIds],
  );

  const atCap = brands.length >= PORTFOLIO_LIMITS.maxBrands;
  const queryDuplicate = isDuplicateName(brands, query);

  const addLibraryBrand = (brand: LibraryBrand): void => {
    if (atCap) return;
    if (selectedIds.includes(brand.id)) return;
    update({ brands: [...brands, libraryBrandToEntry(brand)] });
    setQuery("");
  };

  const addCustomBrand = (name: string): void => {
    if (atCap) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    if (isDuplicateName(brands, trimmed)) return;

    // If the typed name matches a library row exactly, treat it as a library
    // pick instead of a custom one — that's the whole point of the library.
    const match = findLibraryMatch(library, trimmed);
    if (match) {
      addLibraryBrand(match);
      return;
    }
    update({ brands: [...brands, { name: trimmed }] });
    setQuery("");
  };

  const removeBrand = (idx: number): void => {
    update({ brands: brands.filter((_, i) => i !== idx) });
  };

  const unlinkBrand = (idx: number): void => {
    update({
      brands: brands.map((b, i) =>
        i === idx ? convertEntryToCustom(b) : b,
      ),
    });
  };

  const updateCustomName = (idx: number, name: string): void => {
    update({
      brands: brands.map((b, i) => {
        if (i !== idx) return b;
        const match = findLibraryMatch(library, name);
        // If they typed a library brand's exact name, auto-attach.
        if (match) return attachEntryToLibrary(b, match);
        return { ...b, brandId: undefined, name };
      }),
    });
  };

  const updateCustomLogo = (
    idx: number,
    logo: NonNullable<PortfolioDraft["brands"]>[number]["customLogo"],
  ): void => {
    update({
      brands: brands.map((b, i) =>
        i === idx ? { ...b, customLogo: logo } : b,
      ),
    });
  };

  // Auto-detected brand add (DetectedBrands). A detected name that exactly
  // matches an admin-library brand becomes a library pick (vetted logo wins);
  // otherwise it lands as a custom entry — with the public-safe copied logo
  // when Ripple has one on file, or logo-less so the row below prompts an
  // upload via the regular AssetUploader.
  const addDetectedBrand = (entry: {
    name: string;
    customLogo?: NonNullable<PortfolioDraft["brands"]>[number]["customLogo"];
  }): void => {
    if (atCap) return;
    if (isDuplicateName(brands, entry.name)) return;
    const match = findLibraryMatch(library, entry.name);
    if (match) {
      addLibraryBrand(match);
      return;
    }
    update({
      brands: [
        ...brands,
        entry.customLogo
          ? { name: entry.name, customLogo: entry.customLogo }
          : { name: entry.name },
      ],
    });
  };

  return (
    <div className="space-y-5">
      <div>
        <p className={SECTION_LABEL}>Brands you&apos;ve worked with</p>
        <p className="mt-1 text-body-sm text-themed-muted">
          Search the library to grab a vetted logo, or upload your own. We
          show whichever you provide on your portfolio.
        </p>
      </div>

      {/* ── Auto-detected brands (signed-in creators) ───────────────────── */}
      <DetectedBrands
        existingNames={brands.map((b) => b.name)}
        onAdd={(entry) => addDetectedBrand(entry)}
        disabled={atCap}
      />

      {/* ── Search + library picker ─────────────────────────────────────── */}
      <div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 z-10 h-4 w-4 -translate-y-1/2 text-themed-dim" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addCustomBrand(query);
              }
            }}
            placeholder="Search brands or type a new one…"
            disabled={atCap}
            className="glass-input w-full py-2 pl-9 pr-3 text-sm disabled:opacity-50"
            aria-label="Search brand library"
          />
        </div>

        {/* Library chips */}
        {libraryLoaded && library.length > 0 && (
          <div className="mt-3">
            {filteredLibrary.length > 0 ? (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {filteredLibrary.slice(0, 18).map((brand) => (
                  <button
                    key={brand.id}
                    type="button"
                    onClick={() => addLibraryBrand(brand)}
                    disabled={atCap}
                    className="surface-card group flex items-center gap-2 p-2 text-left transition-[border-color,background-color,box-shadow] duration-state ease-state hover:border-[var(--border-strong)] hover:bg-[var(--sel)] hover:shadow-[inset_0_2px_0_0_var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                    title={brand.name}
                  >
                    <BrandLogo
                      src={brand.logoUrl}
                      alt={`${brand.name} logo`}
                      size={32}
                    />
                    <span className="min-w-0 flex-1 truncate text-body-sm font-medium text-themed">
                      {brand.name}
                    </span>
                    <Plus className="h-4 w-4 shrink-0 text-themed-dim group-hover:text-[var(--color-primary)]" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="border border-dashed border-[var(--border-strong)] bg-[var(--surface)] p-3 text-center text-body-sm text-themed-muted">
                {query
                  ? "No matches in the library. Press Enter to add it as a custom brand."
                  : "No more brands in the library."}
              </div>
            )}
          </div>
        )}

        {/* Empty library — keep the custom-add affordance obvious */}
        {libraryLoaded && library.length === 0 && (
          <p className="mt-2 text-body-sm text-themed-muted">
            The brand library is empty right now. Type a name and press Enter
            to add your own.
          </p>
        )}

        {/* Inline "add as custom" CTA when query has no library match */}
        {query.trim() && !findLibraryMatch(library, query) && (
          <div className="mt-3">
            <AddRowButton
              onClick={() => addCustomBrand(query)}
              disabled={atCap || queryDuplicate}
            >
              <Plus className="h-4 w-4" />
              {queryDuplicate
                ? `"${query.trim()}" is already added`
                : `Add "${query.trim()}" as a custom brand`}
            </AddRowButton>
          </div>
        )}

        {atCap && (
          <p className="mt-2 text-body-sm text-[var(--color-danger)]">
            You&apos;ve added the maximum of {PORTFOLIO_LIMITS.maxBrands}{" "}
            brands.
          </p>
        )}
      </div>

      {/* ── Selected brands ─────────────────────────────────────────────── */}
      {brands.length > 0 && (
        <div className="space-y-2">
          <p className={SECTION_LABEL}>
            Your brands{" "}
            <span className="tabular-nums">
              ({brands.length}/{PORTFOLIO_LIMITS.maxBrands})
            </span>
          </p>
          {brands.map((brand, idx) => {
            const matched = isLibraryMatched(brand);
            const libraryEntry = matched
              ? library.find((x) => x.id === brand.brandId)
              : null;
            return (
              <div
                key={`${brand.brandId ?? "custom"}-${idx}`}
                className="surface-card p-3"
              >
                {matched ? (
                  <div className="flex items-center gap-3">
                    <BrandLogo
                      src={libraryEntry?.logoUrl ?? null}
                      alt={`${brand.name} logo`}
                      size={40}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body-sm font-medium text-themed">
                        {brand.name}
                      </p>
                      <p className="flex items-center gap-1.5 font-mono text-micro uppercase text-[var(--color-success)]">
                        <Check className="h-3 w-3" /> Logo from library
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => unlinkBrand(idx)}
                      className="p-2 text-themed-dim transition-colors duration-state ease-state hover:text-themed"
                      title="Use a custom logo instead"
                      aria-label={`Switch ${brand.name} to a custom logo`}
                    >
                      <Link2Off className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeBrand(idx)}
                      className={ROW_ACTION}
                      title="Remove"
                      aria-label={`Remove ${brand.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3">
                    <AssetUploader
                      label=""
                      single
                      max={1}
                      value={brand.customLogo ? [brand.customLogo] : []}
                      onChange={(next) => updateCustomLogo(idx, next[0])}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <input
                        value={brand.name}
                        onChange={(e) =>
                          updateCustomName(idx, e.target.value)
                        }
                        placeholder="Brand name"
                        aria-label={`Brand ${idx + 1} name`}
                        maxLength={120}
                        className={`w-full ${INPUT}`}
                      />
                      <p className="text-body-sm text-themed-muted">
                        Upload a logo or just leave the name. We&apos;ll save
                        it as a new brand.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeBrand(idx)}
                      className={ROW_ACTION}
                      title="Remove"
                      aria-label={`Remove ${brand.name || "brand"}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Small logo tile — falls back to a placeholder when the storage path doesn't
 * resolve (e.g. private bucket without a public URL configured) so the picker
 * never shows a broken-image icon.
 */
function BrandLogo({
  src,
  alt,
  size,
}: {
  src: string | null;
  alt: string;
  size: number;
}) {
  const [errored, setErrored] = useState(false);
  if (!src || errored) {
    return (
      <div
        className="flex shrink-0 items-center justify-center border border-[var(--hairline)] bg-[var(--surface-secondary)] text-themed-dim"
        style={{ width: size, height: size }}
        aria-hidden
      >
        <ImageOff className="h-4 w-4" />
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- public S3 logo from arbitrary host; next/image would require remotePatterns
    <img
      src={src}
      alt={alt}
      width={size}
      height={size}
      onError={() => setErrored(true)}
      className="shrink-0 border border-[var(--hairline)] bg-white object-contain"
      style={{ width: size, height: size }}
    />
  );
}

// ─── Step 9: Testimonials ────────────────────────────────────────────────────

export function TestimonialsStep({ draft, update }: StepProps) {
  const testimonials = draft.testimonials ?? [];
  const setTestimonial = (
    idx: number,
    patch: Partial<(typeof testimonials)[number]>,
  ): void => {
    update({
      testimonials: testimonials.map((t, i) =>
        i === idx ? { ...t, ...patch } : t,
      ),
    });
  };
  return (
    <div className="space-y-3">
      <p className={SECTION_LABEL}>
        Testimonials from brands you&apos;ve worked with (optional)
      </p>
      <p className="text-body-sm text-themed-muted">
        A short quote from a brand contact is the strongest trust signal you
        can show.
      </p>
      {testimonials.map((t, idx) => (
        <div key={idx} className="surface-card space-y-2 p-3">
          <div className="flex items-start gap-2">
            <textarea
              value={t.quote}
              onChange={(e) => setTestimonial(idx, { quote: e.target.value })}
              placeholder="What did they say about working with you?"
              aria-label={`Testimonial ${idx + 1} quote`}
              maxLength={600}
              rows={3}
              className={`flex-1 resize-none ${INPUT}`}
            />
            <button
              type="button"
              aria-label={`Remove testimonial ${idx + 1}`}
              onClick={() =>
                update({
                  testimonials: testimonials.filter((_, i) => i !== idx),
                })
              }
              className={ROW_ACTION}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <div className="flex gap-2">
            <input
              value={t.name}
              onChange={(e) => setTestimonial(idx, { name: e.target.value })}
              placeholder="Name"
              aria-label={`Testimonial ${idx + 1} name`}
              maxLength={80}
              className={`flex-1 ${INPUT}`}
            />
            <input
              value={t.title ?? ""}
              onChange={(e) =>
                setTestimonial(idx, { title: e.target.value || undefined })
              }
              placeholder="Role @ Company"
              aria-label={`Testimonial ${idx + 1} role`}
              maxLength={120}
              className={`flex-1 ${INPUT}`}
            />
          </div>
        </div>
      ))}
      {testimonials.length < PORTFOLIO_LIMITS.maxTestimonials && (
        <AddRowButton
          onClick={() =>
            update({
              testimonials: [...testimonials, { quote: "", name: "" }],
            })
          }
        >
          <Plus className="h-4 w-4" /> Add testimonial
        </AddRowButton>
      )}
    </div>
  );
}

// ─── Step 10: Aesthetic ──────────────────────────────────────────────────────

const VIBES = [
  "MINIMAL",
  "BOLD_EDITORIAL",
  "PLAYFUL",
  "LUXURY",
  "DARK_MODE",
  "VIBRANT",
] as const;

export function AestheticStep({ draft, update }: StepProps) {
  const aesthetic = draft.aesthetic ?? { vibe: "BOLD_EDITORIAL" as const };
  return (
    <div className="space-y-4">
      <div>
        <p className={`mb-2 ${SECTION_LABEL}`}>Choose a vibe</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {VIBES.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={aesthetic.vibe === v}
              onClick={() => update({ aesthetic: { ...aesthetic, vibe: v } })}
              className={`border px-3 py-2.5 text-body-sm transition-[border-color,background-color,box-shadow] duration-state ease-state ${
                aesthetic.vibe === v
                  ? "border-[var(--border-strong)] bg-[var(--sel)] font-medium text-[var(--link)] shadow-[inset_2px_0_0_0_var(--color-primary)]"
                  : "border-[var(--hairline)] bg-[var(--surface)] text-themed hover:border-[var(--border-strong)]"
              }`}
            >
              {v.replace(/_/g, " ").toLowerCase()}
            </button>
          ))}
        </div>
      </div>
      <div className="flex gap-3">
        <div className="flex-1">
          <label className="mb-1.5 block text-sm font-medium text-themed">
            Primary color
          </label>
          <HexColorInput
            value={aesthetic.primaryColor ?? "#7c3aed"}
            onChange={(hex) =>
              update({ aesthetic: { ...aesthetic, primaryColor: hex } })
            }
            ariaLabel="Primary color"
          />
        </div>
        <div className="flex-1">
          <label className="mb-1.5 block text-sm font-medium text-themed">
            Accent color
          </label>
          <HexColorInput
            value={aesthetic.accentColor ?? "#06b6d4"}
            onChange={(hex) =>
              update({ aesthetic: { ...aesthetic, accentColor: hex } })
            }
            ariaLabel="Accent color"
          />
        </div>
      </div>
      <TextAreaField
        label="Design notes (optional)"
        value={aesthetic.notes ?? ""}
        onChange={(v) => update({ aesthetic: { ...aesthetic, notes: v } })}
        placeholder="Anything specific you want the designer to know."
        maxLength={800}
      />
    </div>
  );
}
