"use client";

/**
 * CampaignPayEditor — inline pay-structure editor for the Finances page's
 * "Earnings by Campaign" rows. Full pay lane parity with the campaign page:
 * base pay, view-bonus tiers, OR CPM (rate / per-unit / cap / min) — the two
 * bonus types are mutually exclusive (server enforces it too). Saves through
 * the SAME PATCH /api/campaigns/[id] the campaign page uses.
 *
 * Brand-linked campaigns render read-only with a "Set by <brand>" note.
 */
import { useState } from "react";
import { Check, Eye, Pencil, Plus, X } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { seedViewBonusTiers } from "@/lib/pay-tier-seeds";

export interface CampaignPayInfo {
  id: string;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: "REPLACE" | "ADD";
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmMinViews: number | null;
  /** Non-null = brand-controlled campaign (read-only here). */
  brandName: string | null;
}

type Mode = "bonus" | "cpm";

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}
function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return n.toLocaleString();
}

function hasCpm(info: CampaignPayInfo): boolean {
  return info.cpmRate !== null && info.cpmRate > 0;
}

function paySummary(info: CampaignPayInfo): string {
  const parts: string[] = [];
  parts.push(
    info.paymentPerVideo !== null && info.paymentPerVideo > 0
      ? `${fmtMoney(info.paymentPerVideo)}/video`
      : "No base pay",
  );
  if (hasCpm(info)) {
    parts.push(`${fmtMoney(info.cpmRate as number)} per ${fmtViews(info.cpmViewUnit)} views`);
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
  const [mode, setMode] = useState<Mode>("bonus");
  const [draftBasePay, setDraftBasePay] = useState("");
  const [draftMinViews, setDraftMinViews] = useState("");
  const [draftTiers, setDraftTiers] = useState<{ views: number; bonus: number }[]>([]);
  const [draftCpmRate, setDraftCpmRate] = useState("");
  const [draftCpmUnit, setDraftCpmUnit] = useState("1000");
  const [draftCpmCap, setDraftCpmCap] = useState("");
  const [draftCpmMin, setDraftCpmMin] = useState("");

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
    setMode(hasCpm(info) ? "cpm" : "bonus");
    setDraftBasePay(info.paymentPerVideo !== null ? String(info.paymentPerVideo) : "");
    setDraftMinViews(info.basePayMinViews > 0 ? String(info.basePayMinViews) : "");
    setDraftTiers(
      info.viewBonuses.length > 0 ? info.viewBonuses.map((t) => ({ ...t })) : seedViewBonusTiers(),
    );
    setDraftCpmRate(info.cpmRate !== null ? String(info.cpmRate) : "");
    setDraftCpmUnit(String(info.cpmViewUnit || 1000));
    setDraftCpmCap(info.cpmCapViews !== null ? String(info.cpmCapViews) : "");
    setDraftCpmMin(info.cpmMinViews !== null ? String(info.cpmMinViews) : "");
    setEditing(true);
  };

  const save = async () => {
    setSaving(true);
    try {
      const num = (s: string) => {
        const n = parseFloat(s);
        return isNaN(n) ? null : n;
      };
      const body: Record<string, unknown> = {
        paymentPerVideo: num(draftBasePay),
        basePayMinViews: Math.max(0, Math.round(Number(draftMinViews) || 0)),
      };
      if (mode === "cpm") {
        // CPM lane — clear view bonuses (mutually exclusive).
        body.viewBonuses = [];
        body.cpmRate = num(draftCpmRate);
        body.cpmViewUnit = Math.max(1, Math.round(Number(draftCpmUnit) || 1000));
        body.cpmCapViews = draftCpmCap.trim() === "" ? null : Math.round(Number(draftCpmCap));
        body.cpmMinViews = draftCpmMin.trim() === "" ? null : Math.round(Number(draftCpmMin));
      } else {
        // View-bonus lane — clear CPM (mutually exclusive).
        body.cpmRate = null;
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

  const inputCls =
    "w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-lg px-2 py-1.5 text-themed text-xs focus:outline-none transition-all tabular-nums";

  return (
    <div className="mt-2 pt-2 border-t border-themed space-y-2.5">
      <div className="flex items-center gap-2">
        <label className="text-xs text-themed-dim shrink-0 w-28">Base pay / video</label>
        <div className="relative flex-1 max-w-[120px]">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
          <input inputMode="decimal" placeholder="0.00" value={draftBasePay} onChange={(e) => setDraftBasePay(e.target.value)} className={inputCls + " pl-6"} />
        </div>
      </div>

      {/* Pay-mode toggle: View bonuses XOR CPM */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">Bonus type</span>
        <div className="inline-flex rounded-lg border border-themed overflow-hidden">
          {(["bonus", "cpm"] as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`px-3 py-1 text-xs transition-colors ${
                mode === m ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed"
              }`}
            >
              {m === "bonus" ? "View bonuses" : "CPM"}
            </button>
          ))}
        </div>
      </div>

      {mode === "cpm" ? (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">CPM rate $</label>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
              <input inputMode="decimal" placeholder="1.00" value={draftCpmRate} onChange={(e) => setDraftCpmRate(e.target.value)} className={inputCls + " pl-6"} />
            </div>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">Per views</label>
            <input inputMode="numeric" placeholder="1000" value={draftCpmUnit} onChange={(e) => setDraftCpmUnit(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">Cap views (optional)</label>
            <input inputMode="numeric" placeholder="—" value={draftCpmCap} onChange={(e) => setDraftCpmCap(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">Min views (optional)</label>
            <input inputMode="numeric" placeholder="—" value={draftCpmMin} onChange={(e) => setDraftCpmMin(e.target.value)} className={inputCls} />
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-themed-dim">
              View bonuses ({info.viewBonusMode === "ADD" ? "add to" : "replace"} base) — blank pay skips a tier
            </span>
            <button type="button" onClick={() => setDraftTiers((t) => [...t, { views: 0, bonus: 0 }])} className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors">
              <Plus className="w-3 h-3" />
              Add tier
            </button>
          </div>
          {draftTiers.map((tier, i) => (
            <div key={i} className="flex items-center gap-2">
              <div className="relative flex-1">
                <Eye className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-themed-dim" />
                <input inputMode="numeric" placeholder="Views" aria-label="Bonus tier views" value={tier.views || ""} onChange={(e) => setDraftTiers((tiers) => tiers.map((t, j) => (j === i ? { ...t, views: parseInt(e.target.value) || 0 } : t)))} className={inputCls + " pl-7"} />
              </div>
              <span className="text-themed-dim text-xs shrink-0">→</span>
              <div className="relative flex-1">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
                <input inputMode="decimal" placeholder="Pay" aria-label="Bonus tier amount" value={tier.bonus || ""} onChange={(e) => setDraftTiers((tiers) => tiers.map((t, j) => (j === i ? { ...t, bonus: parseFloat(e.target.value) || 0 } : t)))} className={inputCls + " pl-6"} />
              </div>
              <button type="button" onClick={() => setDraftTiers((tiers) => tiers.filter((_, j) => j !== i))} aria-label={`Remove ${fmtViews(tier.views)} views tier`} className="text-themed-dim hover:text-red-400 transition-colors shrink-0">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={() => setEditing(false)} disabled={saving} className="text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
          Cancel
        </button>
        <button type="button" onClick={save} disabled={saving} className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 border border-emerald-500/30 hover:border-emerald-500/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
          <Check className="w-3.5 h-3.5" />
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
