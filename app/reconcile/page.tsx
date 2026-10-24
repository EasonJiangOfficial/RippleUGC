"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { Check, Archive, AlertTriangle, Rocket } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { isPlanTier, PLAN_TIER_LABELS } from "@/lib/plan-tiers";

interface ReconcileCampaign {
  id: string;
  name: string;
  color: string;
  description: string | null;
  createdAt: string;
  accountCount: number;
  accounts: { id: string; platform: string; username: string }[];
  postCount: number;
  lastPostAt: string | null;
}

interface ReconcileData {
  needsReconcile: boolean;
  plan: string;
  campaignLimit: number;
  activeCount: number;
  mustArchive: number;
  campaigns: ReconcileCampaign[];
}

function relativeDate(iso: string | null): string {
  if (!iso) return "No posts yet";
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / (1000 * 60 * 60 * 24));
  if (days <= 0) return "Posted today";
  if (days === 1) return "Posted yesterday";
  if (days < 30) return `Posted ${days}d ago`;
  if (days < 365) return `Posted ${Math.floor(days / 30)}mo ago`;
  return `Posted ${Math.floor(days / 365)}y ago`;
}

/**
 * Forced downgrade-reconcile chooser (blocking).
 *
 * Shown when a creator's active campaign count exceeds their new plan cap. They
 * pick which campaigns to KEEP (up to the cap); the rest are archived — a soft,
 * reversible state (data preserved, auto-restored on re-upgrade). The
 * ReconcileGate routes expired/downgraded users here and blocks the rest of the
 * app until they resolve it. Every constraint is also enforced server-side in
 * /api/campaigns/reconcile, so this UI is purely the chooser, not the gate.
 */
export default function ReconcilePage() {
  const router = useRouter();
  const [data, setData] = useState<ReconcileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/campaigns/reconcile", { cache: "no-store" });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const body: ReconcileData = await res.json();
      // Already resolved (or never needed) — leave the blocking page.
      if (!body.needsReconcile) {
        router.replace("/dashboard");
        return;
      }
      setData(body);
      // Pre-select the most recently active campaigns up to the cap, so the
      // default is sensible and the user can adjust.
      const byActivity = [...body.campaigns].sort((a, b) => {
        const at = a.lastPostAt ? new Date(a.lastPostAt).getTime() : 0;
        const bt = b.lastPostAt ? new Date(b.lastPostAt).getTime() : 0;
        return bt - at;
      });
      setKeep(new Set(byActivity.slice(0, body.campaignLimit).map((c) => c.id)));
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : "Could not load your UGC Deals.",
      );
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    load();
  }, [load]);

  const limit = data?.campaignLimit ?? 0;
  const keepCount = keep.size;
  const overLimit = keepCount > limit;
  const archiveCount = (data?.activeCount ?? 0) - keepCount;

  const toggle = useCallback(
    (id: string) => {
      setSubmitError(null);
      setKeep((prev) => {
        const next = new Set(prev);
        if (next.has(id)) {
          next.delete(id);
        } else {
          // Hard-cap selection at the plan limit so the user can't pick too many.
          if (next.size >= limit) return prev;
          next.add(id);
        }
        return next;
      });
    },
    [limit],
  );

  const submit = useCallback(async () => {
    if (overLimit || keepCount > limit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/campaigns/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepIds: Array.from(keep) }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        router.replace("/dashboard?reconciled=true");
        return;
      }
      setSubmitError(body?.error || "Could not save your choice. Please try again.");
    } catch {
      setSubmitError("Could not save your choice. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }, [keep, keepCount, limit, overLimit, router]);

  // ⛳ ONE SOURCE FOR THE PLAN'S NAME (2026-09-02). This was a hand-typed
  // if-ladder with no LITE branch, so a Pro-to-Lite downgrade — the exact move
  // the owner's new caps make common — held the creator on a screen that said
  // "You're now on LITE", printing the raw enum byte at them.
  const planLabel = useMemo(() => {
    const p = (data?.plan ?? "").toUpperCase();
    return isPlanTier(p) ? PLAN_TIER_LABELS[p] : p;
  }, [data?.plan]);

  if (loading) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-4 text-center px-4">
        <p className="text-sm text-themed-muted">
          We couldn&apos;t load your UGC Deals. {loadError}
        </p>
        <button
          type="button"
          onClick={load}
          className="rounded-md border border-themed px-4 py-2 text-sm font-medium text-themed hover:bg-[var(--surface-hover)]"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-[70vh] w-full flex flex-col items-center px-4 py-10">
      <div className="w-full max-w-3xl">
        <motion.div
          className="text-center mb-8"
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
        >
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 border border-[color-mix(in_srgb,var(--color-warning)_25%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-micro font-semibold uppercase text-[var(--color-warning)] mb-5">
            <AlertTriangle className="w-3.5 h-3.5" />
            Your plan changed: choose what to keep
          </div>
          {/* ⚠️ `text-heading-2` (32px / 400), not 36-40px at font-bold.
              Owner, 2026-08-28: *"if theres any surfaces with that big ass
              ugly bolded font fix it"*. This is a forced-downgrade GATE the
              creator is held on, not a marketing hero, and it was one of the
              loudest headings left in the app. The shimmer span keeps its own
              display face — that is the one emphasised word, not the whole
              line. Same size as components/ui/PageHeader.tsx now uses. */}
          <h1 className="text-heading-2 text-themed">
            Keep up to{" "}
            <span className="text-shimmer font-display italic font-normal">
              {limit} UGC Deal{limit === 1 ? "" : "s"}
            </span>
          </h1>
          <p className="mt-3 text-base text-themed-muted max-w-xl mx-auto leading-relaxed">
            {/* FREE is the lapsed-trial state, never a plan name (owner,
                2026-10-23: "there is no free tier"). */}
            {data.plan.toUpperCase() === "FREE" ? (
              <>
                Your trial has ended. Choose Lite, Pro or Max to add UGC deals.
                Until then you can keep {limit} active UGC Deal
                {limit === 1 ? "" : "s"}. You have{" "}
              </>
            ) : (
              <>
                You&apos;re now on{" "}
                <span className="text-themed font-medium">{planLabel}</span>, which
                includes {limit} active UGC Deal{limit === 1 ? "" : "s"}. You have{" "}
              </>
            )}
            {data.activeCount}. Pick the {limit} to keep. The rest are{" "}
            <span className="text-themed font-medium">archived, not deleted</span>
            . Nothing is lost: archived UGC Deals keep all their posts and data,
            and are restored automatically if you upgrade again.
          </p>
        </motion.div>

        {/* Selection counter */}
        <div className="flex items-center justify-between mb-4 px-1">
          <span className="text-sm font-medium text-themed-muted">
            Keeping{" "}
            <span className={overLimit ? "text-[var(--color-danger)]" : "text-themed"}>
              {keepCount}
            </span>{" "}
            / {limit}
          </span>
          <span className="inline-flex items-center gap-1.5 text-sm text-themed-dim">
            <Archive className="w-3.5 h-3.5" />
            {archiveCount} will be archived
          </span>
        </div>

        {submitError && (
          <div className="mb-4 border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-4 py-3 text-body-sm text-[var(--color-danger)] text-center">
            {submitError}
          </div>
        )}

        {/* Campaign list */}
        <div className="flex flex-col gap-3 mb-8">
          {data.campaigns.map((c) => {
            const selected = keep.has(c.id);
            const atCap = !selected && keepCount >= limit;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => toggle(c.id)}
                disabled={atCap}
                aria-pressed={selected}
                className={[
                  "w-full text-left rounded-2xl border p-4 flex items-center gap-4 transition-all",
                  selected
                    ? "border-[var(--color-primary)] bg-[var(--sel)] shadow-[inset_2px_0_0_var(--color-primary)]"
                    : atCap
                      ? "border-themed opacity-50 cursor-not-allowed"
                      : "border-themed hover:border-themed-strong hover:bg-[var(--surface-hover)]",
                ].join(" ")}
              >
                {/* Checkbox */}
                <span
                  className={[
                    "shrink-0 w-6 h-6 rounded-md border-2 flex items-center justify-center",
                    selected
                      ? "bg-[var(--accent-fill)] border-[var(--accent-fill)] text-[var(--accent-fill-label)]"
                      : "border-themed",
                  ].join(" ")}
                >
                  {selected && <Check className="w-4 h-4" />}
                </span>

                {/* Color dot */}
                <span
                  className="shrink-0 w-3 h-3 rounded-full"
                  style={{ backgroundColor: c.color }}
                />

                {/* Name + activity */}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-themed truncate">
                    {c.name}
                  </p>
                  <p className="text-xs text-themed-dim mt-0.5">
                    {c.postCount} post{c.postCount === 1 ? "" : "s"} ·{" "}
                    {relativeDate(c.lastPostAt)} · {c.accountCount} account
                    {c.accountCount === 1 ? "" : "s"}
                  </p>
                </div>

                {/* Keep/Archive badge */}
                <span
                  className={[
                    "shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full",
                    selected
                      ? "bg-[var(--sel)] text-[var(--color-primary)]"
                      : "bg-[var(--surface-secondary)] text-themed-dim",
                  ].join(" ")}
                >
                  {selected ? "Keep" : "Archive"}
                </span>
              </button>
            );
          })}
        </div>

        {/* Confirm */}
        <GlassCard className="p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-sm text-themed-muted text-center sm:text-left">
            {keepCount === limit
              ? `You'll keep ${keepCount} and archive ${archiveCount}.`
              : `Select ${limit - keepCount} more to keep the maximum.`}
          </p>
          <Button
            type="button"
            variant="primary"
            onClick={submit}
            isLoading={submitting}
            disabled={overLimit || keepCount === 0}
            className="w-full sm:w-auto rounded-xl gap-2"
          >
            {submitting ? (
              "Saving..."
            ) : (
              <>
                <Rocket className="w-4 h-4" />
                Confirm &amp; continue
              </>
            )}
          </Button>
        </GlassCard>
      </div>
    </div>
  );
}
