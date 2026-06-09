"use client";

/**
 * CreatorPaymentCustomizeCard — per-creator payment override editor.
 *
 * Mounted on the brand creator detail page (app/brand/creators/[id]). Talks
 * to /api/brand/creators/[id]/payment-override (GET / PUT / DELETE).
 *
 * UX model: the deal is three composable components — base pay, CPM, view
 * bonuses. Each SECTION toggles between "Campaign default" (shows the
 * campaign value read-only, stored as NULL = inherit) and "Custom for this
 * creator" (editable inputs, stored as explicit values). Inheritance is
 * per-field on the server (lib/pay-overrides.ts) — a custom base pay keeps
 * the campaign's bonuses and CPM untouched. "Reset all" deletes the
 * override row entirely.
 *
 * Overrides apply to posts synced AFTER the change (snapshot-time
 * resolution) — already-synced posts keep their locked rate. The card says
 * so explicitly so brands aren't surprised that history doesn't reprice.
 */
import { useCallback, useEffect, useState } from "react";
import { DollarSign, Plus, RotateCcw, Save, Trash2, Info } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";

interface ViewBonus {
  views: number;
  bonus: number;
}
interface CpmTier {
  views: number;
  ratePerUnit: number;
}

/** The full payment field set, as serialized by the override API. */
interface PayFields {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[];
  viewBonusMode: string;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[];
}

/** Override row — null field = inherits the campaign value. */
interface OverrideFields {
  paymentPerVideo: number | null;
  basePayMinViews: number | null;
  viewBonuses: ViewBonus[] | null;
  viewBonusMode: string | null;
  cpmRate: number | null;
  cpmViewUnit: number | null;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[] | null;
}

interface OverrideResponse {
  campaignDefaults: PayFields;
  override: OverrideFields | null;
  effective: PayFields;
}

function fmtMoney(n: number | null): string {
  if (n === null) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

/** Section toggle: Campaign default ↔ Custom for this creator. */
function SectionToggle({
  custom,
  onChange,
}: {
  custom: boolean;
  onChange: (custom: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-1 rounded-lg border border-themed p-0.5 text-xs">
      <button
        type="button"
        onClick={() => onChange(false)}
        className={`rounded-md px-2 py-1 transition-colors ${
          !custom
            ? "bg-[var(--surface-secondary)] text-themed font-medium"
            : "text-themed-dim hover:text-themed-muted"
        }`}
      >
        Campaign default
      </button>
      <button
        type="button"
        onClick={() => onChange(true)}
        className={`rounded-md px-2 py-1 transition-colors ${
          custom
            ? "bg-amber-500/15 text-amber-500 font-medium"
            : "text-themed-dim hover:text-themed-muted"
        }`}
      >
        Custom
      </button>
    </div>
  );
}

export function CreatorPaymentCustomizeCard({
  creatorId,
}: {
  creatorId: string;
}) {
  const toast = useToast();
  const [data, setData] = useState<OverrideResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Section custom toggles
  const [baseCustom, setBaseCustom] = useState(false);
  const [cpmCustom, setCpmCustom] = useState(false);
  const [bonusCustom, setBonusCustom] = useState(false);

  // Base section drafts
  const [basePay, setBasePay] = useState("");
  const [minViews, setMinViews] = useState("");
  // CPM section drafts
  const [cpmRate, setCpmRate] = useState("");
  const [cpmUnit, setCpmUnit] = useState("1000");
  const [cpmCap, setCpmCap] = useState("");
  const [cpmTiers, setCpmTiers] = useState<CpmTier[]>([]);
  // Bonus section drafts
  const [bonusMode, setBonusMode] = useState("REPLACE");
  const [bonusTiers, setBonusTiers] = useState<ViewBonus[]>([]);

  /** Seed the section toggles + drafts from a fresh API response. */
  const seed = useCallback((body: OverrideResponse) => {
    const o = body.override;
    const eff = body.effective;
    setBaseCustom(
      o !== null && (o.paymentPerVideo !== null || o.basePayMinViews !== null),
    );
    setCpmCustom(
      o !== null &&
        (o.cpmRate !== null ||
          o.cpmViewUnit !== null ||
          o.cpmCapViews !== null ||
          o.cpmTiers !== null),
    );
    setBonusCustom(
      o !== null && (o.viewBonuses !== null || o.viewBonusMode !== null),
    );
    setBasePay(eff.paymentPerVideo === null ? "" : String(eff.paymentPerVideo));
    setMinViews(eff.basePayMinViews ? String(eff.basePayMinViews) : "");
    setCpmRate(eff.cpmRate === null ? "" : String(eff.cpmRate));
    setCpmUnit(String(eff.cpmViewUnit || 1000));
    setCpmCap(eff.cpmCapViews ? String(eff.cpmCapViews) : "");
    setCpmTiers(eff.cpmTiers ?? []);
    setBonusMode(eff.viewBonusMode ?? "REPLACE");
    setBonusTiers(eff.viewBonuses ?? []);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/brand/creators/${creatorId}/payment-override`);
      if (!res.ok) throw new Error("load-failed");
      const body: OverrideResponse = await res.json();
      setData(body);
      seed(body);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [creatorId, seed]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      // Per-SECTION semantics over the per-FIELD API: a section on "Campaign
      // default" sends explicit nulls (reset to inherit); a custom section
      // sends explicit values. Unfinished tier rows (views 0) are dropped.
      const body = {
        paymentPerVideo: baseCustom ? (parseFloat(basePay) || 0) : null,
        basePayMinViews: baseCustom ? (parseInt(minViews, 10) || 0) : null,
        cpmRate: cpmCustom ? (parseFloat(cpmRate) || 0) : null,
        cpmViewUnit: cpmCustom
          ? Math.max(1, parseInt(cpmUnit, 10) || 1000)
          : null,
        // Custom + empty cap = explicitly UNCAPPED (0), not "inherit".
        cpmCapViews: cpmCustom ? (parseInt(cpmCap, 10) || 0) : null,
        cpmTiers: cpmCustom ? cpmTiers.filter((t) => t.views > 0) : null,
        viewBonusMode: bonusCustom ? bonusMode : null,
        viewBonuses: bonusCustom
          ? bonusTiers.filter((t) => t.views > 0 || t.bonus > 0)
          : null,
      };
      const res = await fetch(
        `/api/brand/creators/${creatorId}/payment-override`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(typeof d.error === "string" ? d.error : "Save failed");
      }
      const fresh: OverrideResponse = await res.json();
      setData(fresh);
      seed(fresh);
      toast.success(
        fresh.override
          ? "Custom payment saved — applies to videos synced from now on"
          : "Creator now uses the campaign defaults",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const resetAll = async () => {
    setResetting(true);
    try {
      const res = await fetch(
        `/api/brand/creators/${creatorId}/payment-override`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error("reset-failed");
      const fresh: OverrideResponse = await res.json();
      setData(fresh);
      seed(fresh);
      toast.success("Reset to campaign defaults");
    } catch {
      toast.error("Couldn't reset to campaign defaults");
    } finally {
      setResetting(false);
    }
  };

  if (loading) {
    return (
      <GlassCard>
        <Header hasOverride={false} />
        <div className="flex items-center justify-center py-8">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  if (!data) return null;

  const d = data.campaignDefaults;
  const hasOverride = data.override !== null;

  return (
    <GlassCard>
      <Header hasOverride={hasOverride} />
      <p className="-mt-3 mb-4 text-xs text-themed-dim flex items-start gap-1.5">
        <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
        <span>
          Customize what THIS creator earns without changing the campaign.
          Changes apply to videos synced from now on — already-tracked videos
          keep their locked rate.
        </span>
      </p>

      <div className="space-y-5">
        {/* ── Base pay ─────────────────────────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-themed-muted">
              Base pay per video
            </span>
            <SectionToggle custom={baseCustom} onChange={setBaseCustom} />
          </div>
          {baseCustom ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-themed-dim mb-1">
                  Pay per video ($)
                </label>
                <Input
                  type="number"
                  min={0}
                  step={0.01}
                  value={basePay}
                  placeholder="0.00"
                  onChange={(e) => setBasePay(e.target.value)}
                />
              </div>
              <div>
                <label className="block text-xs text-themed-dim mb-1">
                  Min views for base pay
                </label>
                <Input
                  type="number"
                  min={0}
                  value={minViews}
                  placeholder="0"
                  onChange={(e) => setMinViews(e.target.value)}
                />
              </div>
            </div>
          ) : (
            <p className="text-sm text-themed-dim">
              {fmtMoney(d.paymentPerVideo)} / video
              {d.basePayMinViews > 0
                ? ` over ${fmtViews(d.basePayMinViews)} views`
                : ""}
            </p>
          )}
        </section>

        {/* ── CPM ──────────────────────────────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-themed-muted">
              CPM pay (per views)
            </span>
            <SectionToggle custom={cpmCustom} onChange={setCpmCustom} />
          </div>
          {cpmCustom ? (
            <div className="space-y-2">
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs text-themed-dim mb-1">
                    Rate ($)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    step={0.01}
                    value={cpmRate}
                    placeholder="0.00"
                    onChange={(e) => setCpmRate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs text-themed-dim mb-1">
                    Per views
                  </label>
                  <Input
                    type="number"
                    min={1}
                    value={cpmUnit}
                    placeholder="1000"
                    onChange={(e) => setCpmUnit(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs text-themed-dim mb-1">
                    Cap (0 = none)
                  </label>
                  <Input
                    type="number"
                    min={0}
                    value={cpmCap}
                    placeholder="e.g. 500000"
                    onChange={(e) => setCpmCap(e.target.value)}
                  />
                </div>
              </div>
              {cpmTiers.map((tier, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={0}
                    placeholder="Above views"
                    aria-label="CPM tier views threshold"
                    value={tier.views || ""}
                    onChange={(e) =>
                      setCpmTiers((ts) =>
                        ts.map((t, j) =>
                          j === i
                            ? { ...t, views: parseInt(e.target.value) || 0 }
                            : t,
                        ),
                      )
                    }
                    className="flex-1"
                  />
                  <Input
                    type="number"
                    min={0}
                    step={0.01}
                    placeholder="Rate ($)"
                    aria-label="CPM tier rate per unit"
                    value={tier.ratePerUnit || ""}
                    onChange={(e) =>
                      setCpmTiers((ts) =>
                        ts.map((t, j) =>
                          j === i
                            ? {
                                ...t,
                                ratePerUnit: parseFloat(e.target.value) || 0,
                              }
                            : t,
                        ),
                      )
                    }
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() =>
                      setCpmTiers((ts) => ts.filter((_, j) => j !== i))
                    }
                    aria-label="Remove CPM tier"
                  >
                    <Trash2 size={16} className="text-red-400" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  setCpmTiers((ts) => [...ts, { views: 0, ratePerUnit: 0 }])
                }
                className="self-start"
              >
                <Plus size={14} className="mr-1" />
                Add CPM tier
              </Button>
            </div>
          ) : (
            <p className="text-sm text-themed-dim">
              {d.cpmRate !== null && d.cpmRate > 0
                ? `${fmtMoney(d.cpmRate)} per ${fmtViews(d.cpmViewUnit)} views${
                    d.cpmCapViews && d.cpmCapViews > 0
                      ? ` up to ${fmtViews(d.cpmCapViews)} views`
                      : ""
                  }${d.cpmTiers.length > 0 ? `, then ${d.cpmTiers.length} tier${d.cpmTiers.length !== 1 ? "s" : ""}` : ""}`
                : "No CPM pay on this campaign"}
            </p>
          )}
        </section>

        {/* ── View bonuses ─────────────────────────────────────────────── */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-themed-muted">
              View bonus tiers
            </span>
            <SectionToggle custom={bonusCustom} onChange={setBonusCustom} />
          </div>
          {bonusCustom ? (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-3">
                {(["REPLACE", "ADD"] as const).map((mode) => (
                  <label
                    key={mode}
                    className="flex items-center gap-2 cursor-pointer"
                  >
                    <input
                      type="radio"
                      name="overrideViewBonusMode"
                      value={mode}
                      checked={bonusMode === mode}
                      onChange={() => setBonusMode(mode)}
                      className="accent-blue-500"
                    />
                    <span className="text-sm text-themed">
                      {mode === "REPLACE"
                        ? "Replace base pay"
                        : "Add onto base pay"}
                    </span>
                  </label>
                ))}
              </div>
              {bonusTiers.map((tier, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={0}
                    placeholder="Views threshold"
                    aria-label="Bonus tier views threshold"
                    value={tier.views || ""}
                    onChange={(e) =>
                      setBonusTiers((ts) =>
                        ts.map((t, j) =>
                          j === i
                            ? { ...t, views: parseInt(e.target.value) || 0 }
                            : t,
                        ),
                      )
                    }
                    className="flex-1"
                  />
                  <Input
                    type="number"
                    min={0}
                    step={0.01}
                    placeholder="Bonus ($)"
                    aria-label="Bonus tier amount"
                    value={tier.bonus || ""}
                    onChange={(e) =>
                      setBonusTiers((ts) =>
                        ts.map((t, j) =>
                          j === i
                            ? { ...t, bonus: parseFloat(e.target.value) || 0 }
                            : t,
                        ),
                      )
                    }
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() =>
                      setBonusTiers((ts) => ts.filter((_, j) => j !== i))
                    }
                    aria-label="Remove bonus tier"
                  >
                    <Trash2 size={16} className="text-red-400" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  setBonusTiers((ts) => [...ts, { views: 0, bonus: 0 }])
                }
                className="self-start"
              >
                <Plus size={14} className="mr-1" />
                Add bonus tier
              </Button>
            </div>
          ) : (
            <p className="text-sm text-themed-dim">
              {d.viewBonuses.length > 0
                ? `${d.viewBonuses.length} tier${d.viewBonuses.length !== 1 ? "s" : ""} · ${
                    d.viewBonusMode === "ADD"
                      ? "adds onto base pay"
                      : "replaces base pay"
                  }`
                : "No view bonuses on this campaign"}
            </p>
          )}
        </section>
      </div>

      <div className="mt-5 flex items-center justify-end gap-2 border-t border-themed pt-4">
        {hasOverride && (
          <Button
            variant="ghost"
            size="sm"
            onClick={resetAll}
            isLoading={resetting}
            title="Remove every customization and use the campaign defaults"
          >
            <RotateCcw size={14} className="mr-1.5" />
            Reset all to campaign defaults
          </Button>
        )}
        <Button size="sm" onClick={save} isLoading={saving}>
          <Save size={14} className="mr-1.5" />
          Save payment for this creator
        </Button>
      </div>
    </GlassCard>
  );
}

function Header({ hasOverride }: { hasOverride: boolean }) {
  return (
    <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
      <DollarSign className="h-5 w-5 text-amber-500 dark:text-amber-400" />
      <h2 className="text-base font-semibold text-themed">Customize Payment</h2>
      {hasOverride && (
        <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-500">
          Custom deal active
        </span>
      )}
    </div>
  );
}
