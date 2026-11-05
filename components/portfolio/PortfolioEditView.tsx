"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import {
  FormStepper,
  type FormStepperEditContext,
} from "@/components/portfolio/FormStepper";
import type { PortfolioDraft } from "@/components/portfolio/usePortfolioDraft";

/**
 * Loads an existing portfolio's saved brief (authorized by the MANAGE token)
 * and renders the multi-step builder in EDIT mode. Reuses the create wizard
 * verbatim — only seeded from the server brief and pointed at the save +
 * regenerate endpoint.
 *
 * `id` is the portfolio id (carried alongside the token from the status page's
 * Edit button — it already appears in every other management URL, so it is not
 * a secret); the token is what actually authorizes the fetch.
 */
export function PortfolioEditView({
  id,
  token,
}: {
  id: string | null;
  token: string | null;
}) {
  const [edit, setEdit] = useState<FormStepperEditContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!id || !token) {
      setError("This edit link is missing its token.");
      setLoading(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/portfolio/${id}/brief?token=${encodeURIComponent(token)}`,
          { cache: "no-store" },
        );
        const data = (await res.json().catch(() => ({}))) as {
          brief?: PortfolioDraft;
          canEdit?: boolean;
          error?: string;
        };
        if (cancelled) return;
        if (!res.ok || !data.brief) {
          setError(data.error ?? "Could not load your portfolio.");
          return;
        }
        if (data.canEdit === false) {
          setError(
            "Your portfolio is currently rebuilding. Come back once it finishes to make more changes.",
          );
          return;
        }
        setEdit({ portfolioId: id, token, initialDraft: data.brief });
      } catch {
        if (!cancelled) setError("Network error. Please try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, token]);

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={24} className="text-themed-dim" />
      </div>
    );
  }

  if (error || !edit) {
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <AlertTriangle className="mx-auto h-10 w-10 text-[var(--color-warning)]" />
        <h1 className="mt-4 text-heading-2 text-themed">
          Can&apos;t edit right now
        </h1>
        <p className="mt-2 text-body text-themed-muted">{error}</p>
        {token && (
          <Link
            href={`/portfolio-maker/status?token=${encodeURIComponent(token)}`}
            className="mt-6 inline-flex items-center gap-1.5 text-body-sm font-medium text-[var(--link)] hover:underline"
          >
            <ArrowLeft className="h-4 w-4" /> Back to your portfolio
          </Link>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="mx-auto max-w-xl px-6 pt-8">
        <Link
          href={`/portfolio-maker/status?token=${encodeURIComponent(edit.token ?? "")}`}
          className="inline-flex items-center gap-1.5 text-body-sm font-medium text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ArrowLeft className="h-4 w-4" /> Back to your portfolio
        </Link>
        {/* Mode banner — an inset Klein edge, not a tinted pill. */}
        <div className="mt-4 border-l-2 border-[var(--color-primary)] pl-3">
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--link)]">
            Editing your portfolio
          </p>
          <p className="mt-1 text-body-sm text-themed-muted">
            Change anything below, then Save &amp; Regenerate to rebuild your
            site. Your link and subdomain stay the same.
          </p>
        </div>
      </div>
      <FormStepper edit={edit} />
    </div>
  );
}
