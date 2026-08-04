"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import { ArrowLeft, AlertTriangle } from "lucide-react";
import {
  FormStepper,
  type FormStepperEditContext,
} from "@/components/portfolio/FormStepper";
import type { PortfolioDraft } from "@/components/portfolio/usePortfolioDraft";

/**
 * Admin full-settings editor. Loads a portfolio's saved brief from the
 * admin route (session-auth, no token) and renders the SAME multi-step builder
 * the creator uses — every field is editable: niches, photos/videos, connected
 * accounts, brands, metrics, testimonials. "Save & Regenerate" PUTs back to the
 * admin route (UNLIMITED, no regen cap) and rebuilds the whole site.
 *
 * On success `onSaved` returns to the detail view, which reloads to show the
 * GENERATING status + the live build log.
 */
export default function PortfolioEditForm({
  portfolioId,
  onCancel,
  onSaved,
}: {
  portfolioId: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [edit, setEdit] = useState<FormStepperEditContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/admin/portfolio-builder/portfolios/${portfolioId}/brief`,
          { cache: "no-store" },
        );
        const data = (await res.json().catch(() => ({}))) as {
          brief?: PortfolioDraft;
          canEdit?: boolean;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.brief) {
          setError(data.error ?? "Could not load this portfolio's brief.");
          return;
        }
        if (data.canEdit === false) {
          setError(
            "This portfolio is currently rebuilding. Wait for it to finish before editing again.",
          );
          return;
        }
        setEdit({
          portfolioId,
          admin: true,
          initialDraft: data.brief,
          onSaved,
        });
      } catch {
        if (!cancelled) setError("Network error. Please try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [portfolioId, onSaved]);

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-muted" />
      </div>
    );
  }

  if (error || !edit) {
    return (
      <div className="space-y-4">
        <BackBtn onCancel={onCancel} />
        <div className="mx-auto max-w-md px-6 py-16 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-[var(--color-warning)]" />
          <p className="mt-3 text-sm text-themed-muted">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <BackBtn onCancel={onCancel} />
      <div className="mx-auto max-w-xl px-1">
        <p className="text-xs uppercase tracking-wide text-[var(--color-primary)]">
          Admin · edit full settings
        </p>
        <p className="mt-1 text-sm text-themed-muted">
          Change anything below — niches, photos/videos, connected accounts,
          brands, metrics. Save &amp; Regenerate rebuilds the whole site. The
          subdomain and owner email stay pinned; the regen cap does not apply.
        </p>
      </div>
      <FormStepper edit={edit} />
    </div>
  );
}

function BackBtn({ onCancel }: { onCancel: () => void }) {
  return (
    <button
      type="button"
      onClick={onCancel}
      className="flex items-center gap-1.5 text-sm font-medium text-themed-muted hover:text-themed"
    >
      <ArrowLeft className="h-4 w-4" /> Cancel edit
    </button>
  );
}
