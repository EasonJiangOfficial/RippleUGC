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
import { formatCompactCount } from "@/lib/format-views";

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
  if (n === null) return "-";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtViews(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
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
        UGC Deal default
      </button>
      <button
        type="button"
        onClick={() => onChange(true)}
        className={`rounded-md px-2 py-1 transition-colors ${
          custom
            ? "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] font-medium"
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

  // Per-field override tracking (null = inherit on the server). Drafts are
  // seeded from EFFECTIVE values for display, so the drafts alone can't tell
  // an inherited value from an explicit override. `seeded` remembers, per
  // field, (a) whether the loaded override row had it EXPLICITLY set,
  // (b) which sections LOADED as Custom, and (c) the seeded draft value —
  // save() only sends a field as explicit when it was already explicit, the
  // brand actually CHANGED it, or the brand flipped its whole section
  // default→Custom THIS SESSION (pin-at-current-value — see save()).
  // Otherwise an open-then-save would freeze every inherited field as an
  // override copy and later campaign deal edits would stop flowing
  // (Codex/Bugbot, PR #280).
  const [seeded, setSeeded] = useState<{
    explicit: Record<keyof OverrideFields, boolean>;
    /** Section toggle state AT LOAD TIME (true = loaded as Custom). */
    sections: { base: boolean; cpm: boolean; bonus: boolean };
    drafts: {
      basePay: string;
      minViews: string;
      cpmRate: string;
      cpmUnit: string;
      cpmCap: string;
      cpmTiers: CpmTier[];
      bonusMode: string;
      bonusTiers: ViewBonus[];
    };
  } | null>(null);

  /** Seed the section toggles + drafts from a fresh API response. */
  const seed = useCallback((body: OverrideResponse) => {
    const o = body.override;
    const eff = body.effective;
    const baseLoadedCustom =
      o !== null && (o.paymentPerVideo !== null || o.basePayMinViews !== null);
    const cpmLoadedCustom =
      o !== null &&
      (o.cpmRate !== null ||
        o.cpmViewUnit !== null ||
        o.cpmCapViews !== null ||
        o.cpmTiers !== null);
    const bonusLoadedCustom =
      o !== null && (o.viewBonuses !== null || o.viewBonusMode !== null);
    setBaseCustom(baseLoadedCustom);
    setCpmCustom(cpmLoadedCustom);
    setBonusCustom(bonusLoadedCustom);
    const drafts = {
      basePay: eff.paymentPerVideo === null ? "" : String(eff.paymentPerVideo),
      minViews: eff.basePayMinViews ? String(eff.basePayMinViews) : "",
      cpmRate: eff.cpmRate === null ? "" : String(eff.cpmRate),
      cpmUnit: String(eff.cpmViewUnit || 1000),
      cpmCap: eff.cpmCapViews ? String(eff.cpmCapViews) : "",
      cpmTiers: eff.cpmTiers ?? [],
      bonusMode: eff.viewBonusMode ?? "REPLACE",
      bonusTiers: eff.viewBonuses ?? [],
    };
    setBasePay(drafts.basePay);
    setMinViews(drafts.minViews);
    setCpmRate(drafts.cpmRate);
    setCpmUnit(drafts.cpmUnit);
    setCpmCap(drafts.cpmCap);
    setCpmTiers(drafts.cpmTiers);
    setBonusMode(drafts.bonusMode);
    setBonusTiers(drafts.bonusTiers);
    setSeeded({
      explicit: {
        paymentPerVideo: o !== null && o.paymentPerVideo !== null,
        basePayMinViews: o !== null && o.basePayMinViews !== null,
        viewBonuses: o !== null && o.viewBonuses !== null,
        viewBonusMode: o !== null && o.viewBonusMode !== null,
        cpmRate: o !== null && o.cpmRate !== null,
        cpmViewUnit: o !== null && o.cpmViewUnit !== null,
        cpmCapViews: o !== null && o.cpmCapViews !== null,
        cpmTiers: o !== null && o.cpmTiers !== null,
      },
      sections: {
        base: baseLoadedCustom,
        cpm: cpmLoadedCustom,
        bonus: bonusLoadedCustom,
      },
      drafts,
    });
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
      // Per-FIELD nullness over the per-FIELD API: null = inherit the
      // campaign value, an explicit value (incl. 0 / []) = override. A field
      // in a "Campaign default" section always resets to inherit. A field in
      // a Custom section is sent as an explicit value ONLY when it was
      // already explicitly overridden, the brand changed it in this session,
      // or the brand flipped the whole section default→Custom THIS SESSION —
      // that flip is explicit intent to PIN the creator at the values shown
      // in the inputs, so every field in the section goes out explicitly
      // even when value-equal to the campaign default (otherwise a later
      // campaign raise would silently reprice the "pinned" creator —
      // adversarial review finding 1, PR #280). An untouched inherited field
      // in a section that LOADED as Custom stays null so future campaign
      // deal edits keep flowing to this creator, and an open-then-save with
      // nothing touched still produces ZERO overrides. Unfinished tier rows
      // (views 0) are dropped.
      const ex = seeded?.explicit;
      const sd = seeded?.drafts;
      const basePinned = baseCustom && !(seeded?.sections.base ?? false);
      const cpmPinned = cpmCustom && !(seeded?.sections.cpm ?? false);
      const bonusPinned = bonusCustom && !(seeded?.sections.bonus ?? false);
      const keep = <T,>(
        sectionCustom: boolean,
        sectionPinned: boolean,
        wasExplicit: boolean | undefined,
        changed: boolean,
        value: T,
      ): T | null =>
        sectionCustom && (sectionPinned || wasExplicit || changed)
          ? value
          : null;

      const parsedBasePay = parseFloat(basePay) || 0;
      const parsedMinViews = parseInt(minViews, 10) || 0;
      const parsedCpmRate = parseFloat(cpmRate) || 0;
      const parsedCpmUnit = Math.max(1, parseInt(cpmUnit, 10) || 1000);
      // Custom + empty cap = explicitly UNCAPPED (0), not "inherit".
      const parsedCpmCap = parseInt(cpmCap, 10) || 0;
      const cleanCpmTiers = cpmTiers.filter((t) => t.views > 0);
      const cleanBonusTiers = bonusTiers.filter(
        (t) => t.views > 0 || t.bonus > 0,
      );

      const body = {
        paymentPerVideo: keep(
          baseCustom,
          basePinned,
          ex?.paymentPerVideo,
          parsedBasePay !== (parseFloat(sd?.basePay ?? "") || 0),
          parsedBasePay,
        ),
        basePayMinViews: keep(
          baseCustom,
          basePinned,
          ex?.basePayMinViews,
          parsedMinViews !== (parseInt(sd?.minViews ?? "", 10) || 0),
          parsedMinViews,
        ),
        cpmRate: keep(
          cpmCustom,
          cpmPinned,
          ex?.cpmRate,
          parsedCpmRate !== (parseFloat(sd?.cpmRate ?? "") || 0),
          parsedCpmRate,
        ),
        cpmViewUnit: keep(
          cpmCustom,
          cpmPinned,
          ex?.cpmViewUnit,
          parsedCpmUnit !== Math.max(1, parseInt(sd?.cpmUnit ?? "", 10) || 1000),
          parsedCpmUnit,
        ),
        cpmCapViews: keep(
          cpmCustom,
          cpmPinned,
          ex?.cpmCapViews,
          parsedCpmCap !== (parseInt(sd?.cpmCap ?? "", 10) || 0),
          parsedCpmCap,
        ),
        cpmTiers: keep(
          cpmCustom,
          cpmPinned,
          ex?.cpmTiers,
          JSON.stringify(cleanCpmTiers) !==
            JSON.stringify((sd?.cpmTiers ?? []).filter((t) => t.views > 0)),
          cleanCpmTiers,
        ),
        viewBonusMode: keep(
          bonusCustom,
          bonusPinned,
          ex?.viewBonusMode,
          bonusMode !== (sd?.bonusMode ?? "REPLACE"),
          bonusMode,
        ),
        viewBonuses: keep(
          bonusCustom,
          bonusPinned,
          ex?.viewBonuses,
          JSON.stringify(cleanBonusTiers) !==
            JSON.stringify(
              (sd?.bonusTiers ?? []).filter((t) => t.views > 0 || t.bonus > 0),
            ),
          cleanBonusTiers,
        ),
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
          ? "Custom payment saved. Applies to videos synced from now on"
          : "Creator now uses the UGC deal defaults",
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
      toast.success("Reset to UGC deal defaults");
    } catch {
      toast.error("Couldn't reset to UGC deal defaults");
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
          Customize what THIS creator earns without changing the UGC deal.
          Changes apply to videos synced from now on. Already-tracked videos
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
                    <Trash2 size={16} className="text-[var(--color-danger)]" />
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
                : "No CPM pay on this UGC deal"}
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
                      className="accent-[var(--color-primary)]"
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
                    <Trash2 size={16} className="text-[var(--color-danger)]" />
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
                : "No view bonuses on this UGC deal"}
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
            title="Remove every customization and use the UGC deal defaults"
          >
            <RotateCcw size={14} className="mr-1.5" />
            Reset all to UGC deal defaults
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
    <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
      <DollarSign className="h-5 w-5 text-[var(--color-warning)]" />
      <h2 className="text-base font-semibold text-themed">Customize Payment</h2>
      {hasOverride && (
        <span className="inline-flex items-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-warning)]">
          Custom deal active
        </span>
      )}
    </div>
  );
}
