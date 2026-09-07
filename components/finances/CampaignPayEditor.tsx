"use client";

/**
 * CampaignPayEditor — inline pay-structure editor for the Finances page's
 * "Earnings by Campaign" rows. Full pay lane parity with the campaign page:
 * base pay (+ its minimum-views gate), view-bonus tiers, and/or CPM (rate /
 * per-unit / cap / min) — the bonus lanes are freely combinable (owner
 * 2026-07-22: mix and match). Saves through the SAME PATCH
 * /api/campaigns/[id] the campaign page uses.
 *
 * The editable form itself lives in the shared
 * components/campaigns/PayStructureForm (also rendered by onboarding's
 * StepPay); this wrapper owns the collapsed summary row, the edit toggle,
 * the fetch, and the toasts.
 *
 * Brand-linked campaigns render read-only with a "Set by <brand>" note.
 */
import { useState } from "react";
import { Pencil } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import {
  PayStructureForm,
  hasCpmValues,
  type PayStructureValues,
} from "@/components/campaigns/PayStructureForm";
import { formatCompactCount } from "@/lib/format-views";

export interface CampaignPayInfo extends PayStructureValues {
  id: string;
  /** Non-null = brand-controlled campaign (read-only here). */
  brandName: string | null;
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
function fmtViews(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n).replace(/\.0(?=[KMB]$)/, "");
}

function paySummary(info: CampaignPayInfo): string {
  const parts: string[] = [];
  parts.push(
    info.paymentPerVideo !== null && info.paymentPerVideo > 0
      ? `${fmtMoney(info.paymentPerVideo)}/video`
      : "No base pay",
  );
  if (hasCpmValues(info)) {
    parts.push(
      info.cpmRate !== null && info.cpmRate > 0
        ? `${fmtMoney(info.cpmRate)} per ${fmtViews(info.cpmViewUnit)} views`
        : "Tiered CPM",
    );
  } else if (info.viewBonuses.length > 0) {
    parts.push(`${info.viewBonuses.length} view bonus tier${info.viewBonuses.length === 1 ? "" : "s"}`);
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

  if (info.brandName !== null) {
    return (
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--hairline)] pt-2 text-body-sm text-themed-dim">
        <span>{paySummary(info)}</span>
        <span className="shrink-0 rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase">
          Set by {info.brandName}
        </span>
      </div>
    );
  }

  const save = async (body: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/campaigns/${info.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(typeof d.error === "string" ? d.error : "Failed to save pay settings");
      }
      toast.success("Pay settings saved");
      setEditing(false);
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save pay settings");
    } finally {
      setSaving(false);
    }
  };

  if (!editing) {
    return (
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--hairline)] pt-2 text-body-sm text-themed-dim">
        <span>{paySummary(info)}</span>
        <button
          type="button"
          onClick={() => setEditing(true)}
          title="Edit this UGC deal's pay structure"
          aria-label="Edit pay structure"
          className="inline-flex shrink-0 items-center gap-1 border border-[var(--border-strong)] px-2 py-1 text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <Pencil className="w-3 h-3" />
          Edit pay
        </button>
      </div>
    );
  }

  return (
    <div className="mt-2 border-t border-[var(--hairline)] pt-2">
      <PayStructureForm
        initial={info}
        saving={saving}
        onSubmit={save}
        onCancel={() => setEditing(false)}
      />
    </div>
  );
}
