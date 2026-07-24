"use client";

/**
 * PayStructureForm — the ONE campaign pay-structure editor form, shared by:
 *
 *   - components/finances/CampaignPayEditor.tsx (inline editor on the
 *     Finances page's "Earnings by Campaign" rows)
 *   - components/onboarding/StepPay.tsx (wizard step 4 — first-campaign pay)
 *
 * Extracted from CampaignPayEditor's editing branch so onboarding renders the
 * SAME editor instead of its old simplified fixed-tier form. Full pay lane:
 * base $/video + minimum views for base pay, plus independently toggleable
 * bonus lanes — view-bonus tiers and/or CPM (rate / per-unit / cap / min).
 * The lanes are freely combinable (owner 2026-07-22: mix and match); a lane
 * toggled OFF is cleared on submit so disabling it cleanly removes its config.
 *
 * The form owns draft state + client-side sanity checks (non-negative,
 * finite, within lib/pay-validation bounds — this edits creator pay) and
 * hands the PATCH body to the caller via onSubmit; it never fetches. The
 * server-side zod schema on PATCH /api/campaigns/[id] remains the authority —
 * the client checks only exist to fail fast with a friendly message.
 */
import { useState, type ReactNode } from "react";
import { Check, Eye, Plus, X } from "lucide-react";
import { seedViewBonusTiers } from "@/lib/pay-tier-seeds";
import { MAX_PAY_RATE, MAX_PAY_VIEWS } from "@/lib/pay-validation";

/** The pay-structure slice of a campaign the form edits. */
export interface PayStructureValues {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: { views: number; bonus: number }[];
  viewBonusMode: "REPLACE" | "ADD";
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmMinViews: number | null;
  /**
   * CPM rate tiers (read-only here — this compact editor has no tier rows,
   * the brand payments page does). Carried so a TIERS-ONLY CPM config seeds
   * the CPM lane ON, and so toggling the lane OFF clears the tiers too —
   * without it, "CPM off" left cpmTiers behind and the engine (which treats
   * non-empty tiers as an active CPM lane) kept paying CPM (#955 verifier).
   */
  cpmTiers: { views: number; ratePerUnit: number }[] | null;
  /**
   * Stack 2 — how a cross-platform video's per-platform views feed pay math.
   * HIGHEST (default, today) = the single best platform's count; COMBINED =
   * the platform counts SUM into the payable total.
   */
  viewAggregationMode: "HIGHEST" | "COMBINED";
  /**
   * Stack 2 — per-campaign view-counting freeze window in days (1-365).
   * null = inherit the admin site-setting default (the inherit-default the
   * brand payments page uses; blank input === null here too).
   */
  viewFreezeDays: number | null;
  /**
   * Stack 2 — fixed per-creator-per-cycle retainer. When enabled it pays every
   * active roster member the amount at cycle close, regardless of views (no
   * proration; additive with video earnings). retainerAmount null/0 = the
   * lane is inactive even when enabled.
   */
  retainerEnabled: boolean;
  retainerAmount: number | null;
}

/** True when the CPM lane is active on these values — a positive flat rate
 *  OR a non-empty tier schedule (either alone activates the engine's lane). */
export function hasCpmValues(
  values: Pick<PayStructureValues, "cpmRate" | "cpmTiers">,
): boolean {
  return (
    (values.cpmRate !== null && values.cpmRate > 0) ||
    (values.cpmTiers?.length ?? 0) > 0
  );
}

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return n.toLocaleString();
}

// ─── Client-side sanity checks (server zod schema is the authority) ─────────

function checkMoney(raw: string, label: string): string | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return `${label} must be a non-negative number`;
  if (n > MAX_PAY_RATE) return `${label} can't exceed $${MAX_PAY_RATE.toLocaleString()}`;
  return null;
}

function checkViews(raw: string, label: string): string | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return `${label} must be a non-negative number`;
  if (n > MAX_PAY_VIEWS) return `${label} can't exceed ${MAX_PAY_VIEWS.toLocaleString()} views`;
  return null;
}

function checkTiers(tiers: readonly { views: number; bonus: number }[]): string | null {
  for (const t of tiers) {
    if (!Number.isFinite(t.views) || !Number.isFinite(t.bonus) || t.views < 0 || t.bonus < 0) {
      return "View bonus tiers must use non-negative numbers";
    }
    if (t.views > MAX_PAY_VIEWS) {
      return `Bonus tier views can't exceed ${MAX_PAY_VIEWS.toLocaleString()}`;
    }
    if (t.bonus > MAX_PAY_RATE) {
      return `Bonus tier pay can't exceed $${MAX_PAY_RATE.toLocaleString()}`;
    }
  }
  return null;
}

/** View-freeze window: blank = inherit the admin default; otherwise a whole
 *  number of days in [1, 365] (mirrors the server zod bound). */
function checkFreezeDays(raw: string): string | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 365) {
    return "View freeze must be a whole number of days between 1 and 365";
  }
  return null;
}

export interface PayStructureFormProps {
  /** Values the drafts initialize from (snapshotted on mount). */
  readonly initial: PayStructureValues;
  readonly saving: boolean;
  /**
   * Receives the PATCH /api/campaigns/[id] body once the drafts pass the
   * client-side sanity checks. The caller performs the save (fetch or the
   * onboarding wizard's shared onSave) and owns success/error surfacing.
   */
  readonly onSubmit: (body: Record<string, unknown>) => void | Promise<void>;
  /** When present, the default action row shows a Cancel button. */
  readonly onCancel?: () => void;
  /**
   * Custom action row (e.g. the onboarding wizard's Continue/Back). Defaults
   * to the finances editor's compact Cancel/Save row.
   */
  readonly renderActions?: (ctx: {
    submit: () => void;
    saving: boolean;
    invalid: boolean;
  }) => ReactNode;
  /**
   * Display-only mode: every control is disabled and the tier add/remove
   * affordances are hidden, so the form shows the current pay lane without
   * letting the viewer change it. Used by the JOIN wizard for a brand replica,
   * whose pay is brand-controlled (the PATCH /api/campaigns/[id] strip is the
   * server-side backstop). Defaults to false → fully editable (finances +
   * onboarding + create wizard are unaffected).
   */
  readonly readOnly?: boolean;
}

export function PayStructureForm({
  initial,
  saving,
  onSubmit,
  onCancel,
  renderActions,
  readOnly = false,
}: PayStructureFormProps) {
  // Independently toggleable bonus lanes (owner 2026-07-22: mix and match).
  // Seeding preserves the old single-lane defaults: CPM on when configured;
  // the bonus-tier lane on when it has tiers OR when nothing is configured
  // (the old default view).
  const [cpmOn, setCpmOn] = useState<boolean>(hasCpmValues(initial));
  const [bonusOn, setBonusOn] = useState<boolean>(
    initial.viewBonuses.length > 0 || !hasCpmValues(initial),
  );
  const [draftBasePay, setDraftBasePay] = useState(
    initial.paymentPerVideo !== null ? String(initial.paymentPerVideo) : "",
  );
  const [draftMinViews, setDraftMinViews] = useState(
    initial.basePayMinViews > 0 ? String(initial.basePayMinViews) : "",
  );
  const [draftTiers, setDraftTiers] = useState<{ views: number; bonus: number }[]>(
    initial.viewBonuses.length > 0
      ? initial.viewBonuses.map((t) => ({ ...t }))
      : seedViewBonusTiers(),
  );
  // View-bonus mode — MONEY-AFFECTING: ADD pays the tier bonus ON TOP of base
  // pay, REPLACE swaps it in. Seeds from `initial` (whose callers all fall back
  // to REPLACE, the schema/DB default — an accidental ADD inflates creator pay,
  // see BrandPaymentsViewBonusMode.component.test.tsx). Editable here because
  // this form is now the ONLY pay editor on the brand payments page and the
  // creator campaign page, both of which used to own a mode control.
  const [draftBonusMode, setDraftBonusMode] = useState<"REPLACE" | "ADD">(
    initial.viewBonusMode === "ADD" ? "ADD" : "REPLACE",
  );
  const [draftCpmRate, setDraftCpmRate] = useState(
    initial.cpmRate !== null ? String(initial.cpmRate) : "",
  );
  const [draftCpmUnit, setDraftCpmUnit] = useState(String(initial.cpmViewUnit || 1000));
  const [draftCpmCap, setDraftCpmCap] = useState(
    initial.cpmCapViews !== null ? String(initial.cpmCapViews) : "",
  );
  const [draftCpmMin, setDraftCpmMin] = useState(
    initial.cpmMinViews !== null ? String(initial.cpmMinViews) : "",
  );
  // Stack 2 — view-counting rules (always present, not a toggle-off lane).
  const [draftAggMode, setDraftAggMode] = useState<"HIGHEST" | "COMBINED">(
    initial.viewAggregationMode === "COMBINED" ? "COMBINED" : "HIGHEST",
  );
  const [draftFreezeDays, setDraftFreezeDays] = useState(
    initial.viewFreezeDays !== null ? String(initial.viewFreezeDays) : "",
  );
  // Retainer — an independently toggleable fixed per-cycle lane.
  const [retainerOn, setRetainerOn] = useState<boolean>(
    initial.retainerEnabled === true,
  );
  const [draftRetainer, setDraftRetainer] = useState(
    initial.retainerAmount !== null ? String(initial.retainerAmount) : "",
  );

  // Only ACTIVE lanes are validated — a lane toggled OFF is cleared on
  // submit, so stale garbage in it can't block a save (or reach the server).
  const invalidMessage =
    checkMoney(draftBasePay, "Base pay") ??
    checkViews(draftMinViews, "Minimum views for base pay") ??
    checkFreezeDays(draftFreezeDays) ??
    (retainerOn ? checkMoney(draftRetainer, "Retainer amount") : null) ??
    (cpmOn
      ? (checkMoney(draftCpmRate, "CPM rate") ??
        checkViews(draftCpmUnit, "CPM view unit") ??
        checkViews(draftCpmCap, "CPM cap views") ??
        checkViews(draftCpmMin, "CPM minimum views"))
      : null) ??
    (bonusOn ? checkTiers(draftTiers) : null);
  const invalid = invalidMessage !== null;

  const submit = () => {
    // Display-only mode never writes — the pay lane is brand-controlled here.
    if (readOnly || saving || invalid) return;
    const num = (s: string) => {
      const n = parseFloat(s);
      return isNaN(n) ? null : n;
    };
    const body: Record<string, unknown> = {
      paymentPerVideo: num(draftBasePay),
      basePayMinViews: Math.max(0, Math.round(Number(draftMinViews) || 0)),
    };
    // Each lane persists when ON and clears when OFF — the lanes are freely
    // combinable (owner 2026-07-22), so BOTH may be included in one body.
    if (cpmOn) {
      body.cpmRate = num(draftCpmRate);
      body.cpmViewUnit = Math.max(1, Math.round(Number(draftCpmUnit) || 1000));
      body.cpmCapViews = draftCpmCap.trim() === "" ? null : Math.round(Number(draftCpmCap));
      body.cpmMinViews = draftCpmMin.trim() === "" ? null : Math.round(Number(draftCpmMin));
    } else {
      // Lane OFF clears the WHOLE lane: the flat rate AND the tier schedule
      // (non-empty tiers alone keep the engine's CPM lane active).
      body.cpmRate = null;
      body.cpmTiers = [];
    }
    if (bonusOn) {
      body.viewBonuses = draftTiers.filter((t) => t.views > 0 && t.bonus > 0);
      body.viewBonusMode = draftBonusMode;
    } else {
      body.viewBonuses = [];
    }
    // Stack 2 counting rules ride in every body (not a toggle-off lane):
    // the mode is always one of two values, and a blank freeze === inherit.
    body.viewAggregationMode = draftAggMode;
    body.viewFreezeDays =
      draftFreezeDays.trim() === "" ? null : Math.round(Number(draftFreezeDays));
    // Retainer lane clears to (false, null) when OFF — mirroring the CPM
    // lane's clear — so disabling it removes the config server-side.
    body.retainerEnabled = retainerOn;
    body.retainerAmount = retainerOn ? num(draftRetainer) : null;
    void onSubmit(body);
  };

  const inputCls =
    "w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-lg px-2 py-1.5 text-themed text-xs focus:outline-none transition-all tabular-nums";

  return (
    <div className="space-y-2.5">
      {/* A disabled fieldset natively disables EVERY nested control (inputs,
          mode toggle, tier add/remove) — the read-only affordance for a brand
          replica's brand-controlled pay lane. The action row below stays
          OUTSIDE it so Continue/Back remain usable. */}
      <fieldset
        disabled={readOnly}
        className="space-y-2.5 min-w-0 m-0 p-0 border-0 disabled:opacity-70"
      >
      <div className="flex items-center gap-2">
        <label className="text-xs text-themed-dim shrink-0 w-28">Base pay / video</label>
        <div className="relative flex-1 max-w-[120px]">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
          <input inputMode="decimal" placeholder="0.00" aria-label="Base pay per video" value={draftBasePay} onChange={(e) => setDraftBasePay(e.target.value)} className={inputCls + " pl-6"} />
        </div>
      </div>

      <div className="flex items-center gap-2">
        <label className="text-xs text-themed-dim shrink-0 w-28">Min views for base</label>
        <div className="relative flex-1 max-w-[120px]">
          <input inputMode="numeric" placeholder="0 (none)" aria-label="Minimum views for base pay" value={draftMinViews} onChange={(e) => setDraftMinViews(e.target.value)} className={inputCls} />
        </div>
      </div>

      {/* Bonus lanes — independently toggleable, freely combinable.
          `flex-wrap` + a `shrink-0` segmented control: in a narrow card (the
          create wizard, the campaign settings column) the control drops onto
          its own line instead of either wrapping its button text onto two
          lines or overflowing the card's clipped edge. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">Bonus lanes</span>
        <div className="inline-flex shrink-0 rounded-lg border border-themed overflow-hidden">
          {(
            [
              ["bonus", "View bonuses", bonusOn, () => setBonusOn((v) => !v)],
              ["cpm", "CPM", cpmOn, () => setCpmOn((v) => !v)],
            ] as const
          ).map(([key, label, on, toggle]) => (
            <button
              key={key}
              type="button"
              onClick={toggle}
              aria-pressed={on}
              className={`px-3 py-1 text-xs whitespace-nowrap transition-colors ${
                on ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {cpmOn && (
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">CPM rate $</label>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
              <input inputMode="decimal" placeholder="1.00" aria-label="CPM rate" value={draftCpmRate} onChange={(e) => setDraftCpmRate(e.target.value)} className={inputCls + " pl-6"} />
            </div>
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">Per views</label>
            <input inputMode="numeric" placeholder="1000" aria-label="CPM view unit" value={draftCpmUnit} onChange={(e) => setDraftCpmUnit(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">Cap views (optional)</label>
            <input inputMode="numeric" placeholder="—" aria-label="CPM cap views" value={draftCpmCap} onChange={(e) => setDraftCpmCap(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-[10px] uppercase tracking-wider text-themed-dim mb-1">Min views (optional)</label>
            <input inputMode="numeric" placeholder="—" aria-label="CPM minimum views" value={draftCpmMin} onChange={(e) => setDraftCpmMin(e.target.value)} className={inputCls} />
          </div>
        </div>
      )}
      {bonusOn && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-themed-dim">
              View bonuses — blank pay skips a tier
            </span>
            <button type="button" onClick={() => setDraftTiers((t) => [...t, { views: 0, bonus: 0 }])} className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors">
              <Plus className="w-3 h-3" />
              Add tier
            </button>
          </div>
          {/* Bonus mode — REPLACE (default) vs ADD. See draftBonusMode above:
              this is the money-affecting toggle the brand payments page and the
              creator campaign page each used to render themselves. */}
          <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label="View bonus mode">
            {(["REPLACE", "ADD"] as const).map((mode) => (
              <label key={mode} className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  name="viewBonusMode"
                  value={mode}
                  checked={draftBonusMode === mode}
                  onChange={() => setDraftBonusMode(mode)}
                  className="accent-blue-500"
                />
                <span className="text-xs text-themed-muted">
                  {mode === "REPLACE" ? "Replace base pay" : "Add onto base pay"}
                </span>
              </label>
            ))}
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

      {/* Stack 2 — how a cross-platform video's per-platform views are counted */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">View counting</span>
        <div className="inline-flex shrink-0 rounded-lg border border-themed overflow-hidden">
          {(
            [
              ["HIGHEST", "Highest platform"],
              ["COMBINED", "Combine platforms"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => setDraftAggMode(mode)}
              aria-pressed={draftAggMode === mode}
              className={`px-3 py-1 text-xs whitespace-nowrap transition-colors ${
                draftAggMode === mode ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <label className="text-xs text-themed-dim shrink-0 w-28">Freeze after (days)</label>
        <div className="relative flex-1 max-w-[120px]">
          <input inputMode="numeric" placeholder="Default" aria-label="View freeze days" value={draftFreezeDays} onChange={(e) => setDraftFreezeDays(e.target.value)} className={inputCls} />
        </div>
      </div>

      {/* Retainer — a fixed per-cycle amount paid regardless of views */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">Per-cycle pay</span>
        <div className="inline-flex shrink-0 rounded-lg border border-themed overflow-hidden">
          <button
            type="button"
            onClick={() => setRetainerOn((v) => !v)}
            aria-pressed={retainerOn}
            className={`px-3 py-1 text-xs whitespace-nowrap transition-colors ${
              retainerOn ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed"
            }`}
          >
            Retainer
          </button>
        </div>
      </div>

      {retainerOn && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <label className="text-xs text-themed-dim shrink-0 w-28">Amount / cycle</label>
            <div className="relative flex-1 max-w-[120px]">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
              <input inputMode="decimal" placeholder="0.00" aria-label="Retainer amount" value={draftRetainer} onChange={(e) => setDraftRetainer(e.target.value)} className={inputCls + " pl-6"} />
            </div>
          </div>
          <p className="text-[11px] text-themed-dim leading-snug">
            Paid every pay cycle to each active roster member, regardless of views.
          </p>
        </div>
      )}

      </fieldset>

      {!readOnly && invalidMessage && (
        <p className="text-xs text-amber-500" role="alert">
          {invalidMessage}
        </p>
      )}

      {renderActions ? (
        renderActions({ submit, saving, invalid })
      ) : !readOnly ? (
        // Display-only mode shows NO default action row — a brand-controlled
        // pay lane has nothing to save. Consumers that need a control in
        // read-only mode (onboarding's Continue) pass renderActions instead.
        <div className="flex items-center justify-end gap-2">
          {onCancel && (
            <button type="button" onClick={onCancel} disabled={saving} className="text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
              Cancel
            </button>
          )}
          <button type="button" onClick={submit} disabled={saving} className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 border border-emerald-500/30 hover:border-emerald-500/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
            <Check className="w-3.5 h-3.5" />
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
