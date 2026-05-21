"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { AssetUploader } from "@/components/portfolio/AssetUploader";
import { TextField, TextAreaField, TagInput } from "@/components/portfolio/FormFields";
import { PORTFOLIO_LIMITS } from "@/lib/portfolio/schema";
import type { PortfolioDraft } from "@/components/portfolio/usePortfolioDraft";

/**
 * Individual step bodies for the portfolio FormStepper. Each step receives the
 * current draft and an `update` patch fn — all state lives in the parent.
 */
export interface StepProps {
  draft: PortfolioDraft;
  update: (patch: PortfolioDraft) => void;
  errors: Record<string, string>;
}

// ─── Step 1: Identity ────────────────────────────────────────────────────────

export function IdentityStep({ draft, update, errors }: StepProps) {
  return (
    <div className="space-y-4">
      <TextField
        label="Email"
        type="email"
        value={draft.email ?? ""}
        onChange={(v) => update({ email: v })}
        placeholder="you@example.com"
        error={errors.email}
        hint="We'll email you a private link to manage your portfolio."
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
        hint={`Your site: ${draft.preferredSlug || "yourname"}.rippleugc.com`}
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
        <div
          key={idx}
          className="rounded-lg border border-[var(--input-border)] bg-[var(--surface)] p-3"
        >
          <div className="flex gap-2">
            <select
              value={h.platform}
              onChange={(e) =>
                setHandle(idx, {
                  platform: e.target.value as (typeof PLATFORMS)[number],
                })
              }
              className="rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-2 py-2 text-sm"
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
              className="flex-1 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() =>
                update({ handles: handles.filter((_, i) => i !== idx) })
              }
              className="rounded-lg p-2 text-[var(--glass-text-dim)] hover:text-[var(--color-danger)]"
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
            inputMode="numeric"
            className="mt-2 w-full rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
          />
        </div>
      ))}
      {handles.length < PORTFOLIO_LIMITS.maxHandles && (
        <button
          type="button"
          onClick={() =>
            update({
              handles: [...handles, { platform: "TIKTOK", handle: "" }],
            })
          }
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--input-border)] py-2.5 text-sm text-[var(--glass-text-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)]"
        >
          <Plus className="h-4 w-4" /> Add handle
        </button>
      )}
      {errors.handles && (
        <p className="text-xs text-[var(--color-danger)]">{errors.handles}</p>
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
        <p className="text-sm font-medium">Highlight metrics (optional)</p>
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
              className="flex-1 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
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
              className="w-28 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() =>
                update({ metrics: metrics.filter((_, i) => i !== idx) })
              }
              className="rounded-lg p-2 text-[var(--glass-text-dim)] hover:text-[var(--color-danger)]"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        {metrics.length < 12 && (
          <button
            type="button"
            onClick={() =>
              update({ metrics: [...metrics, { label: "", value: "" }] })
            }
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--input-border)] py-2 text-sm text-[var(--glass-text-muted)] hover:border-[var(--color-primary)]"
          >
            <Plus className="h-4 w-4" /> Add metric
          </button>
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

// ─── Step 6: Viral screenshots ───────────────────────────────────────────────

export function ViralStep({ draft, update }: StepProps) {
  return (
    <AssetUploader
      label="Viral video screenshots (optional)"
      max={PORTFOLIO_LIMITS.maxViralScreenshots}
      value={draft.viralScreenshots ?? []}
      onChange={(next) => update({ viralScreenshots: next })}
    />
  );
}

// ─── Step 7: Example video URLs ──────────────────────────────────────────────

export function VideosStep({ draft, update }: StepProps) {
  const urls = draft.exampleVideoUrls ?? [];
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">
        Example video links (TikTok, Instagram, YouTube)
      </p>
      {urls.map((url, idx) => (
        <div key={idx} className="flex gap-2">
          <input
            value={url}
            onChange={(e) =>
              update({
                exampleVideoUrls: urls.map((x, i) =>
                  i === idx ? e.target.value : x,
                ),
              })
            }
            placeholder="https://tiktok.com/@you/video/…"
            className="flex-1 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={() =>
              update({
                exampleVideoUrls: urls.filter((_, i) => i !== idx),
              })
            }
            className="rounded-lg p-2 text-[var(--glass-text-dim)] hover:text-[var(--color-danger)]"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      ))}
      {urls.length < PORTFOLIO_LIMITS.maxExampleVideoUrls && (
        <button
          type="button"
          onClick={() => update({ exampleVideoUrls: [...urls, ""] })}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--input-border)] py-2 text-sm text-[var(--glass-text-muted)] hover:border-[var(--color-primary)]"
        >
          <Plus className="h-4 w-4" /> Add video link
        </button>
      )}
    </div>
  );
}

// ─── Step 8: Brands ──────────────────────────────────────────────────────────

interface AdminBrand {
  id: string;
  name: string;
  logoUrl: string;
}

export function BrandsStep({ draft, update }: StepProps) {
  const brands = draft.brands ?? [];
  const [library, setLibrary] = useState<AdminBrand[]>([]);

  useEffect(() => {
    fetch("/api/portfolio/brands")
      .then((r) => (r.ok ? r.json() : { brands: [] }))
      .then((d: { brands?: AdminBrand[] }) => setLibrary(d.brands ?? []))
      .catch(() => setLibrary([]));
  }, []);

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium">Brands you've worked with (optional)</p>
      {brands.map((b, idx) => {
        const matched = library.find((x) => x.id === b.brandId);
        return (
          <div key={idx} className="flex items-center gap-2">
            <input
              value={b.name}
              list="pf-brand-list"
              onChange={(e) => {
                const name = e.target.value;
                const lib = library.find((x) => x.name === name);
                update({
                  brands: brands.map((x, i) =>
                    i === idx
                      ? { ...x, name, brandId: lib?.id }
                      : x,
                  ),
                });
              }}
              placeholder="Brand name"
              className="flex-1 rounded-lg border border-[var(--input-border)] bg-[var(--input-bg)] px-3 py-2 text-sm"
            />
            {matched ? (
              <span className="text-xs text-[var(--color-success)]">
                logo in library
              </span>
            ) : (
              <AssetUploader
                label=""
                single
                max={1}
                value={b.customLogo ? [b.customLogo] : []}
                onChange={(next) =>
                  update({
                    brands: brands.map((x, i) =>
                      i === idx ? { ...x, customLogo: next[0] } : x,
                    ),
                  })
                }
              />
            )}
            <button
              type="button"
              onClick={() =>
                update({ brands: brands.filter((_, i) => i !== idx) })
              }
              className="rounded-lg p-2 text-[var(--glass-text-dim)] hover:text-[var(--color-danger)]"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        );
      })}
      <datalist id="pf-brand-list">
        {library.map((b) => (
          <option key={b.id} value={b.name} />
        ))}
      </datalist>
      {brands.length < PORTFOLIO_LIMITS.maxBrands && (
        <button
          type="button"
          onClick={() =>
            update({ brands: [...brands, { name: "" }] })
          }
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--input-border)] py-2 text-sm text-[var(--glass-text-muted)] hover:border-[var(--color-primary)]"
        >
          <Plus className="h-4 w-4" /> Add brand
        </button>
      )}
    </div>
  );
}

// ─── Step 9: Aesthetic ───────────────────────────────────────────────────────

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
        <p className="mb-2 text-sm font-medium">Choose a vibe</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {VIBES.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => update({ aesthetic: { ...aesthetic, vibe: v } })}
              className={`rounded-lg border px-3 py-2.5 text-sm transition ${
                aesthetic.vibe === v
                  ? "border-[var(--color-primary)] bg-[var(--color-primary)]/10 font-medium text-[var(--color-primary)]"
                  : "border-[var(--input-border)] bg-[var(--surface)]"
              }`}
            >
              {v.replace(/_/g, " ").toLowerCase()}
            </button>
          ))}
        </div>
      </div>
      <div className="flex gap-3">
        <div className="flex-1">
          <label className="mb-1.5 block text-sm font-medium">
            Primary color
          </label>
          <input
            type="color"
            value={aesthetic.primaryColor ?? "#7c3aed"}
            onChange={(e) =>
              update({
                aesthetic: { ...aesthetic, primaryColor: e.target.value },
              })
            }
            className="h-10 w-full rounded-lg border border-[var(--input-border)]"
          />
        </div>
        <div className="flex-1">
          <label className="mb-1.5 block text-sm font-medium">
            Accent color
          </label>
          <input
            type="color"
            value={aesthetic.accentColor ?? "#06b6d4"}
            onChange={(e) =>
              update({
                aesthetic: { ...aesthetic, accentColor: e.target.value },
              })
            }
            className="h-10 w-full rounded-lg border border-[var(--input-border)]"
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
