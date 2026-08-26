"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import { Plus, Sparkles } from "lucide-react";
import type { AssetRef } from "@/lib/portfolio/schema";

/**
 * Auto-detected brands for the portfolio Brands step.
 *
 * Detects the brands the signed-in creator works with
 * (GET /api/portfolio/connected/brands — brand-sponsored campaigns +
 * memberships) and offers one-tap adds:
 *
 *   - Brand HAS a Ripple logo → POST /api/portfolio/connected/brand-logo
 *     copies it into the portfolio's own asset space and the entry arrives
 *     with a `customLogo` AssetRef (public-safe copy baked into the static
 *     site — no private endpoint ever referenced).
 *   - Brand has NO logo → the entry is added without one and the existing
 *     Brands-step row prompts an upload via the regular AssetUploader.
 *
 * Signed-out / no detections → renders nothing; the rest of the form is
 * unchanged.
 */

export interface DetectedBrandEntry {
  name: string;
  customLogo?: AssetRef;
}

interface DetectedBrand {
  brandUserId: string;
  name: string;
  hasLogo: boolean;
}

interface DetectedBrandsProps {
  /** Names already on the form (case-insensitive de-dupe). */
  existingNames: string[];
  /** Adds one brand entry to the form list. */
  onAdd: (entry: DetectedBrandEntry, opts: { missingLogo: boolean }) => void;
  disabled?: boolean;
}

export function DetectedBrands({
  existingNames,
  onAdd,
  disabled = false,
}: DetectedBrandsProps) {
  const [detected, setDetected] = useState<DetectedBrand[] | null>(null);
  const [copying, setCopying] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/portfolio/connected/brands")
      .then(async (r) => {
        if (cancelled) return;
        // Signed out / failed — quietly render nothing (manual path intact).
        if (!r.ok) {
          setDetected([]);
          return;
        }
        const data = (await r.json()) as { brands?: DetectedBrand[] };
        if (!cancelled) setDetected(data.brands ?? []);
      })
      .catch(() => {
        if (!cancelled) setDetected([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const lowerExisting = new Set(existingNames.map((n) => n.trim().toLowerCase()));
  const remaining = (detected ?? []).filter(
    (b) => !lowerExisting.has(b.name.trim().toLowerCase()),
  );

  if (detected === null || remaining.length === 0) return null;

  const add = async (brand: DetectedBrand): Promise<void> => {
    setCopyError(null);
    if (!brand.hasLogo) {
      // No logo on file — add the bare entry; the brand row's AssetUploader
      // prompts the creator to upload one.
      onAdd({ name: brand.name }, { missingLogo: true });
      return;
    }
    setCopying(brand.brandUserId);
    try {
      const res = await fetch("/api/portfolio/connected/brand-logo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandUserId: brand.brandUserId }),
      });
      if (res.ok) {
        const data = (await res.json()) as { assetRef?: AssetRef };
        onAdd(
          { name: brand.name, customLogo: data.assetRef },
          { missingLogo: !data.assetRef },
        );
      } else {
        // Copy failed — still add the brand; the row prompts an upload.
        onAdd({ name: brand.name }, { missingLogo: true });
        setCopyError(
          `Couldn't grab the ${brand.name} logo. Upload one below.`,
        );
      }
    } catch {
      onAdd({ name: brand.name }, { missingLogo: true });
      setCopyError(`Couldn't grab the ${brand.name} logo. Upload one below.`);
    } finally {
      setCopying(null);
    }
  };

  return (
    <div className="rounded-lg border border-[var(--input-border)] bg-[var(--surface)] p-3">
      <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--glass-text-dim)]">
        <Sparkles className="h-3.5 w-3.5" /> Detected from your UGC deals
      </p>
      <p className="mt-1.5 text-body-sm text-themed-muted">
        Brands you work with on RippleUGC. Tap to add. We&apos;ll use their
        logo when one is on file; otherwise we&apos;ll ask you to upload one.
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {remaining.map((brand) => (
          <button
            key={brand.brandUserId}
            type="button"
            disabled={disabled || copying !== null}
            onClick={() => void add(brand)}
            /* Tag variant, not a pill: 1px border, 2px radius, transparent
               fill (spec § Components → Status). */
            className="flex h-6 items-center gap-1.5 rounded-[2px] border border-[var(--border-strong)] px-2 text-xs font-medium text-themed transition-colors duration-state ease-state hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] disabled:opacity-50"
          >
            {copying === brand.brandUserId ? (
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            {brand.name}
            {!brand.hasLogo && (
              <span className="text-themed-dim">(logo needed)</span>
            )}
          </button>
        ))}
      </div>
      {copyError && (
        <p className="mt-2 text-body-sm text-[var(--color-danger)]">
          {copyError}
        </p>
      )}
    </div>
  );
}
