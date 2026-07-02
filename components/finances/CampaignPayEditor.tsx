"use client";

/**
 * CampaignPayEditor — inline pay-structure editor for the Finances page's
 * "Earnings by Campaign" rows.
 *
 * Creators tweak a campaign's base $/video and view-bonus tiers right where
 * they read their earnings, without hopping to the campaign settings page.
 * Saves through the SAME PATCH /api/campaigns/[id] the campaign page uses.
 *
 * Brand-linked campaigns render read-only with a "Set by <brand>" note —
 * the server strips brand-owned pay fields from creator PATCHes anyway.
 *
 * Bonus-type exclusivity: campaigns on CPM pay (cpmRate/cpmTiers active)
 * only expose base-pay editing here — sending view bonuses alongside an
 * active CPM lane would 400 (lib/pay-validation). CPM itself is edited on
 * the campaign page.
 */

import { useState } from "react";
import { Check, Eye, Pencil, Plus, X } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { seedViewBonusTiers } from "@/lib/pay-tier-seeds";

export interface CampaignPayInfo {
  id: string;
  paymentPerVideo: number | null;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: "REPLACE" | "ADD";
  /** True when the campaign has an active CPM lane (rate or tiers). */
  hasCpm: boolean;
  /** Non-null = brand-controlled campaign (read-only here). */
  brandName: string | null;
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return n.toLocaleString();
}

function paySummary(info: CampaignPayInfo): string {
  const parts: string[] = [];
  parts.push(
    info.paymentPerVideo !== null && info.paymentPerVideo > 0
      ? `${fmtMoney(info.paymentPerVideo)}/video`
      : "No base pay",
  );
  if (info.hasCpm) {
    parts.push("CPM pay");
  } else if (info.viewBonuses.length > 0) {
    parts.push(
      `${info.viewBonuses.length} view bonus tier${info.viewBonuses.length === 1 ? "" : "s"}`,
    );
  } else {
    parts.push("No view bonuses");
  }
  return parts.join(" · ");
}

export function CampaignPayEditor({
  info,
  onSaved,
}: {
  info: CampaignPayInfo;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draftBasePay, setDraftBasePay] = useState("");
  const [draftTiers, setDraftTiers] = useState<{ views: number; bonus: number }[]>([]);

  // Brand campaigns: pay is owned by the brand — read-only note only.
  if (info.brandName !== null) {
    return (
      <div className="mt-2 pt-2 border-t border-themed flex items-center justify-between gap-2 text-xs text-themed-dim">
        <span>{paySummary(info)}</span>
        <span className="shrink-0 uppercase tracking-wider text-[10px] px-2 py-0.5 rounded-md border border-themed">
          Set by {info.brandName}
        </span>
      </div>
    );
  }

  const startEditing = () => {
    setDraftBasePay(
      info.paymentPerVideo !== null ? String(info.paymentPerVideo) : "",
    );
    // Pre-seed the five common thresholds when there are no tiers yet so the
    // user only types the pay amounts; rows left with a blank/0 bonus are
    // dropped on save. Existing tiers are never overwritten.
    setDraftTiers(
      info.viewBonuses.length > 0
        ? info.viewBonuses.map((t) => ({ ...t }))
        : seedViewBonusTiers(),
    );
    setEditing(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const payment = parseFloat(draftBasePay);
      const body: Record<string, unknown> = {
        paymentPerVideo: isNaN(payment) ? null : payment,
      };
      if (!info.hasCpm) {
        // Both fields must be filled for a tier to persist — this also drops
        // untouched pre-seeded rows (threshold filled, bonus left blank).
        body.viewBonuses = draftTiers.filter((t) => t.views > 0 && t.bonus > 0);
        body.viewBonusMode = info.viewBonusMode;
      }
      const res = await fetch(`/api/campaigns/${info.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(
          typeof d.error === "string" ? d.error : "Failed to save pay settings",
        );
      }
      toast.success("Pay settings saved");
      setEditing(false);
      onSaved();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to save pay settings",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <div className="mt-2 pt-2 border-t border-themed flex items-center justify-between gap-2 text-xs text-themed-dim">
        <span>{paySummary(info)}</span>
        <button
          type="button"
          onClick={startEditing}
          title="Edit this campaign's pay structure"
          aria-label="Edit pay structure"
          className="shrink-0 inline-flex items-center gap-1 text-themed-muted hover:text-themed border border-themed rounded-lg px-2 py-1 transition-colors"
        >
          <Pencil className="w-3 h-3" />
          Edit pay
        </button>
      </div>
    );
  }

  return (
    <div className="mt-2 pt-2 border-t border-themed space-y-2">
      <div className="flex items-center gap-2">
        <label className="text-xs text-themed-dim shrink-0">
          Base pay per video
        </label>
        <div className="relative flex-1 max-w-[140px]">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">
            $
          </span>
          <input
            type="number"
            min="0"
            step="0.01"
            placeholder="0.00"
            value={draftBasePay}
            onChange={(e) => setDraftBasePay(e.target.value)}
            className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-lg pl-6 pr-2 py-1.5 text-themed text-xs focus:outline-none transition-all"
          />
        </div>
      </div>

      {info.hasCpm ? (
        <p className="text-xs text-themed-dim italic">
          This campaign uses CPM pay — edit it on the campaign page.
        </p>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-themed-dim">
              View bonuses ({info.viewBonusMode === "ADD" ? "add to" : "replace"}{" "}
              base pay) — leave the pay blank to skip a tier
            </span>
            <button
              type="button"
              onClick={() =>
                setDraftTiers((tiers) => [...tiers, { views: 0, bonus: 0 }])
              }
              className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors"
            >
              <Plus className="w-3 h-3" />
              Add tier
            </button>
          </div>
          {draftTiers.map((tier, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Eye className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-themed-dim" />
                <input
                  type="number"
                  min="0"
                  placeholder="Views"
                  aria-label="Bonus tier views threshold"
                  value={tier.views || ""}
                  onChange={(e) =>
                    setDraftTiers((tiers) =>
                      tiers.map((t, j) =>
                        j === i
                          ? { ...t, views: parseInt(e.target.value) || 0 }
                          : t,
                      ),
                    )
                  }
                  className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-lg pl-7 pr-2 py-1.5 text-themed text-xs focus:outline-none transition-all"
                />
              </div>
              <span className="text-themed-dim text-xs shrink-0">→</span>
              <div className="relative flex-1">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">
                  $
                </span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Pay"
                  aria-label="Bonus tier amount"
                  value={tier.bonus || ""}
                  onChange={(e) =>
                    setDraftTiers((tiers) =>
                      tiers.map((t, j) =>
                        j === i
                          ? { ...t, bonus: parseFloat(e.target.value) || 0 }
                          : t,
                      ),
                    )
                  }
                  className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-lg pl-6 pr-2 py-1.5 text-themed text-xs focus:outline-none transition-all"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraftTiers((tiers) => tiers.filter((_, j) => j !== i))
                }
                aria-label={`Remove ${fmtViews(tier.views)} views tier`}
                className="text-themed-dim hover:text-red-400 transition-colors shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setEditing(false)}
          disabled={saving}
          className="text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 border border-emerald-500/30 hover:border-emerald-500/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
        >
          <Check className="w-3.5 h-3.5" />
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
