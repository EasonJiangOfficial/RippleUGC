"use client";

/**
 * PayStructureForm — the ONE campaign pay-structure editor form, shared by:
 *
 *   - components/finances/CampaignPayEditor.tsx (inline editor on the
 *     Finances page's "Earnings by Campaign" rows)
 *   - components/onboarding/StepPay.tsx (wizard step 4), itself rendered by
 *     the onboarding, create and JOIN wizards
 *   - app/campaigns/[id]/page.tsx (the creator campaign page's pay section)
 *   - app/brand/payments/page.tsx (the brand Payment Structure card)
 *
 * Extracted from CampaignPayEditor's editing branch so every surface renders
 * the SAME editor. Full pay lane: base $/video + minimum views for base pay,
 * plus independently toggleable bonus lanes — view-bonus tiers and/or CPM
 * (rate / per-unit / cap / min). The lanes are freely combinable (owner
 * 2026-07-22: mix and match); a lane toggled OFF is cleared on submit so
 * disabling it cleanly removes its config.
 *
 * THREE fixed-amount lanes coexist and are deliberately NOT interchangeable:
 *   - base pay  — per VIDEO (paymentPerVideo + basePayMinViews)
 *   - retainer  — a fixed amount EVERY pay cycle (recurring)
 *   - flat rate — a ONE-TIME amount, paid on a creator's first pay cycle and
 *                 never again (owner 2026-07-26). Once-only is enforced
 *                 server-side by CampaignFlatRateClaim's
 *                 UNIQUE(campaignId, creatorId), written inside closePayCycle's
 *                 boundary-locked transaction — never by this form.
 *
 * THIS FORM IS THE ONLY EDITOR for every pay field it renders. The
 * hand-rolled brand/campaign-page editors it replaced are gone, so anything
 * NOT rendered here has no editor anywhere in the product. That is why the
 * three money-affecting CPM settings — cpmMode, tierEvaluationMode and the
 * CPM rate-tier rows — live under the "Advanced CPM" disclosure rather than
 * being dropped: they are rarely touched (hence hidden by default, per the
 * owner's "this shit is ugly" brief) but a campaign stuck on REPLACE or
 * COMBINED_FLAT with no way back is a money defect.
 *
 * The form owns draft state + client-side sanity checks (non-negative,
 * finite, within lib/pay-validation bounds — this edits creator pay) and
 * hands the PATCH body to the caller via onSubmit; it never fetches. The
 * server-side zod schema on PATCH /api/campaigns/[id] (and PATCH
 * /api/brand/campaign) remains the authority — the client checks only exist
 * to fail fast with a friendly message.
 */
import { useId, useState, type ReactNode } from "react";
import { Check, ChevronRight, Eye, Lock, Plus, X } from "lucide-react";
import { seedViewBonusTiers } from "@/lib/pay-tier-seeds";
import { MAX_PAY_RATE, MAX_PAY_VIEWS } from "@/lib/pay-validation";
// The PURE constants module, deliberately NOT "@/lib/view-freeze" — that one
// imports PrismaClient and this is a client component.
import { DEFAULT_VIEW_FREEZE_DAYS } from "@/lib/view-freeze-defaults";
import { formatCompactCount } from "@/lib/format-views";

/** How the CPM lane composes against the base+bonus lane. */
export type CpmMode = "ADD" | "REPLACE";

/** How the CPM rate tiers read the creator's views. */
export type TierEvaluationMode =
  | "PER_VIDEO"
  | "COMBINED_BRACKETED"
  | "COMBINED_FLAT";

/**
 * Lanes a caller can freeze while the rest of the form stays editable.
 *
 *   - "counting" — viewAggregationMode + viewFreezeDays
 *   - "retainer" — retainerEnabled + retainerAmount
 *   - "flatRate" — flatRateEnabled + flatRateAmount
 *
 * The JOIN wizard locks all three ONLY for a BRAND-SPONSORED master, where the
 * brand really did commit to the numbers and finish-join copies them onto the
 * replica verbatim (its brand strip drops every edit except `notes`). It used
 * to lock them UNCONDITIONALLY because finishSchema / JoinEdits did not declare
 * the keys — a schema limitation shown to a joiner as "Set by the campaign" on
 * a community campaign with no brand behind it (owner report 2026-08). The
 * commit now accepts all six for a NOT-sponsored master, so an OPEN campaign's
 * joiner edits their own counting rules, retainer and one-time flat rate.
 */
export type PayLaneKey = "counting" | "retainer" | "flatRate";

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
   * CPM rate tiers — EDITABLE, under the "Advanced CPM" disclosure. Also
   * seeds the CPM lane ON for a TIERS-ONLY config, and toggling the lane OFF
   * clears the tiers too: without that, "CPM off" left cpmTiers behind and
   * the engine (which treats non-empty tiers as an active CPM lane) kept
   * paying CPM (#955 verifier).
   */
  cpmTiers: { views: number; ratePerUnit: number }[] | null;
  /**
   * MONEY-AFFECTING. ADD = total is base + bonus + CPM; REPLACE = total is
   * max(base + bonus, CPM). Edited under the "Advanced CPM" disclosure —
   * before that surface existed a brand that saved REPLACE could never get
   * back to ADD from anywhere in the product.
   */
  cpmMode: CpmMode;
  /**
   * MONEY-AFFECTING, and the most destructive of the three: COMBINED_FLAT
   * reprices ALL of the creator's views at the reached tier's rate
   * retroactively. Edited under the "Advanced CPM" disclosure.
   */
  tierEvaluationMode: TierEvaluationMode;
  /**
   * Stack 2 — how a cross-platform video's per-platform views feed pay math.
   * HIGHEST (default, today) = the single best platform's count; COMBINED =
   * the platform counts SUM into the payable total.
   */
  viewAggregationMode: "HIGHEST" | "COMBINED";
  /**
   * Stack 2 — per-campaign view-counting freeze window in days (1-365).
   * null = inherit the admin site-setting default. The INPUT prefills with
   * DEFAULT_VIEW_FREEZE_DAYS when this is null (owner 2026-07-26: "it should
   * have 14 in the spot, like in the field, as default"), but a CLEARED input
   * still submits null === inherit — see draftFreezeDays below.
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
  /**
   * One-time flat rate — a SINGLE payment per creator per campaign. Distinct
   * from BOTH neighbours: the retainer repeats every cycle, base pay is per
   * video; this pays once and never again. flatRateAmount null/0 = the lane is
   * inactive even when enabled.
   *
   * Turning the lane off and back on does NOT re-pay anyone: once-only is
   * enforced server-side by CampaignFlatRateClaim's UNIQUE(campaignId,
   * creatorId), not by this config.
   */
  flatRateEnabled: boolean;
  flatRateAmount: number | null;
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
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n).replace(/\.0(?=[KMB]$)/, "");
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

/** CPM rate tiers (threshold → rate above it). Unfinished rows (threshold 0)
 *  are dropped on submit, so only FILLED rows are bounds-checked here.
 *  Duplicate thresholds are rejected up front — the server's zod refine
 *  (`hasUniqueViewThresholds`) returns a far less friendly message. */
function checkCpmTiers(
  tiers: readonly { views: number; ratePerUnit: number }[],
): string | null {
  const filled = tiers.filter((t) => t.views > 0);
  for (const t of filled) {
    if (!Number.isFinite(t.views) || !Number.isFinite(t.ratePerUnit) || t.ratePerUnit < 0) {
      return "CPM rate tiers must use non-negative numbers";
    }
    if (t.views > MAX_PAY_VIEWS) {
      return `CPM tier views can't exceed ${MAX_PAY_VIEWS.toLocaleString()}`;
    }
    if (t.ratePerUnit > MAX_PAY_RATE) {
      return `CPM tier rate can't exceed $${MAX_PAY_RATE.toLocaleString()}`;
    }
  }
  if (new Set(filled.map((t) => t.views)).size !== filled.length) {
    return "Each CPM tier needs a different views threshold";
  }
  return null;
}

/**
 * An ARMED retainer must carry a real amount. `checkMoney` passes a blank
 * input (blank = "not set" for every optional money field here), and
 * `num("")` → null, so without this an armed toggle saved
 * `retainerEnabled: true, retainerAmount: null` — which zod accepts (no
 * cross-field refine) and `activeRetainerAmount` in lib/pay-cycle-service.ts
 * reads as the lane being OFF. The UI would claim "Retainer ON, $X" while the
 * engine paid $0.
 */
function checkRetainerArmed(raw: string): string | null {
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n) || n <= 0) {
    return "Retainer amount must be more than $0 while the retainer lane is on";
  }
  return null;
}

/**
 * An ARMED flat rate must carry a real amount — the exact hazard
 * `checkRetainerArmed` above exists for, on the exact same shape.
 * `checkMoney` passes a blank input and `num("")` → null, so without this an
 * armed toggle saved `flatRateEnabled: true, flatRateAmount: null`, which zod
 * accepts (no cross-field refine) and `activeFlatRateAmount` in
 * lib/pay-cycle-service.ts reads as the lane being OFF. The UI would claim
 * "Flat rate ON, $X" while the engine paid $0 — and because the flat rate is
 * ONCE-ONLY, that silent $0 is worse than the retainer's: no CampaignFlatRateClaim
 * is written for a $0 lane, so the error is at least recoverable, but the brand
 * would have believed a one-time payment already went out.
 */
function checkFlatRateArmed(raw: string): string | null {
  const n = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(n) || n <= 0) {
    return "Flat rate amount must be more than $0 while the flat rate lane is on";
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
  /**
   * Lanes frozen while the REST of the form stays editable — the JOIN wizard's
   * BRAND-SPONSORED case, where the pay step is the brand's and its counting
   * rules, retainer and one-time flat rate are copied verbatim from the master.
   * Their controls render disabled with a "Set by the campaign" note, and
   * their keys are OMITTED from the submitted body so a locked lane can never
   * be written. Defaults to none — which is what a NOT-sponsored (open /
   * community) master now passes, because nobody set those numbers for it.
   */
  readonly lockedLanes?: readonly PayLaneKey[];
  /**
   * Flow the EDITABLE lanes into two CSS columns from `md` up, instead of one
   * tall stack. Opt-in and off by default, so the create wizard, onboarding
   * and the JOIN replica — all of which render this form in a narrow column —
   * are byte-identical. The UGC deal page turns it on while editing, where the
   * form has the card's full width: a 775px single stack beside a ~230px
   * earnings summary was the dead space the owner reported. The split point is
   * fixed in the markup (pay lanes | counting, retainer and one-time pay), not
   * balanced by the browser, so it cannot move when a lane is added.
   */
  readonly laneColumns?: boolean;
}

export function PayStructureForm({
  initial,
  saving,
  onSubmit,
  onCancel,
  renderActions,
  readOnly = false,
  lockedLanes,
  laneColumns = false,
}: PayStructureFormProps) {
  // Stable per-instance prefix. The bonus-mode radios are a NAME-GROUPED
  // control with no <form> wrapper, so a hardcoded name collides across
  // concurrently-mounted editors (the Finances page maps one CampaignPayEditor
  // per campaign): the browser scopes the group to the document and only the
  // last-mounted instance renders a checked radio.
  const uid = useId();
  const countingLocked = lockedLanes?.includes("counting") ?? false;
  const retainerLocked = lockedLanes?.includes("retainer") ?? false;
  const flatRateLocked = lockedLanes?.includes("flatRate") ?? false;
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
  // ─── Advanced CPM (money-affecting, hidden by default) ────────────────────
  const [draftCpmMode, setDraftCpmMode] = useState<CpmMode>(
    initial.cpmMode === "REPLACE" ? "REPLACE" : "ADD",
  );
  const [draftTierEval, setDraftTierEval] = useState<TierEvaluationMode>(
    initial.tierEvaluationMode === "COMBINED_BRACKETED" ||
      initial.tierEvaluationMode === "COMBINED_FLAT"
      ? initial.tierEvaluationMode
      : "PER_VIDEO",
  );
  const [draftCpmTiers, setDraftCpmTiers] = useState<
    { views: number; ratePerUnit: number }[]
  >(initial.cpmTiers ? initial.cpmTiers.map((t) => ({ ...t })) : []);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Stack 2 — view-counting rules (always present, not a toggle-off lane).
  const [draftAggMode, setDraftAggMode] = useState<"HIGHEST" | "COMBINED">(
    initial.viewAggregationMode === "COMBINED" ? "COMBINED" : "HIGHEST",
  );
  // Freeze window. Owner 2026-07-26: the field must SHOW 14, not render an
  // empty box with a "Default" placeholder — so an unset campaign prefills the
  // platform default as a real, editable value.
  //
  // The constant is DEFAULT_VIEW_FREEZE_DAYS (lib/view-freeze-defaults.ts), NOT
  // DEFAULT_MATURITY_WINDOW_DAYS. Both are 14 today, but they are different
  // settings — this field controls how long a POST keeps counting views; the
  // maturity window controls how long after a CYCLE CLOSES a post keeps
  // earning top-ups. Importing the wrong one would silently retarget this
  // field the first time an admin moved either value apart.
  //
  // Behaviour note (deliberate, and the one real semantic change): prefilling
  // means a save now persists an EXPLICIT 14 where it previously persisted
  // null === "inherit SiteSettings.viewFreezeDays". Those resolve identically
  // today (the site default is also 14), and they diverge only if an admin
  // later changes the site-wide value — at which point a campaign saved
  // through this form keeps 14 instead of following. Clearing the field still
  // submits null, so inherit remains reachable on purpose.
  const [draftFreezeDays, setDraftFreezeDays] = useState(
    initial.viewFreezeDays !== null
      ? String(initial.viewFreezeDays)
      : String(DEFAULT_VIEW_FREEZE_DAYS),
  );
  // Retainer — an independently toggleable fixed per-cycle lane.
  const [retainerOn, setRetainerOn] = useState<boolean>(
    initial.retainerEnabled === true,
  );
  const [draftRetainer, setDraftRetainer] = useState(
    initial.retainerAmount !== null ? String(initial.retainerAmount) : "",
  );
  // Flat rate — an independently toggleable ONE-TIME lane.
  const [flatRateOn, setFlatRateOn] = useState<boolean>(
    initial.flatRateEnabled === true,
  );
  const [draftFlatRate, setDraftFlatRate] = useState(
    initial.flatRateAmount !== null ? String(initial.flatRateAmount) : "",
  );

  // Only ACTIVE lanes are validated — a lane toggled OFF is cleared on
  // submit, so stale garbage in it can't block a save (or reach the server).
  // A LOCKED lane is not submitted, so its (brand-owned) values must never be
  // able to block the joiner's save either.
  const invalidMessage =
    checkMoney(draftBasePay, "Base pay") ??
    checkViews(draftMinViews, "Minimum views for base pay") ??
    (countingLocked ? null : checkFreezeDays(draftFreezeDays)) ??
    (retainerOn && !retainerLocked
      ? (checkMoney(draftRetainer, "Retainer amount") ??
        checkRetainerArmed(draftRetainer))
      : null) ??
    (flatRateOn && !flatRateLocked
      ? (checkMoney(draftFlatRate, "Flat rate amount") ??
        checkFlatRateArmed(draftFlatRate))
      : null) ??
    (cpmOn
      ? (checkMoney(draftCpmRate, "CPM rate") ??
        checkViews(draftCpmUnit, "CPM view unit") ??
        checkViews(draftCpmCap, "CPM cap views") ??
        checkViews(draftCpmMin, "CPM minimum views") ??
        checkCpmTiers(draftCpmTiers))
      : null) ??
    (bonusOn ? checkTiers(draftTiers) : null);
  const invalid = invalidMessage !== null;

  // The Advanced disclosure force-opens when one of ITS fields is what's
  // blocking the save — otherwise the error text names a field the user
  // cannot see.
  const advancedExpanded =
    advancedOpen || (cpmOn && checkCpmTiers(draftCpmTiers) !== null);
  // Non-default advanced values are summarised ON the collapsed trigger, so a
  // campaign actually priced on REPLACE / COMBINED_FLAT / rate tiers never
  // hides that fact behind a closed disclosure.
  const advancedSummary = (() => {
    const parts: string[] = [];
    const tierCount = draftCpmTiers.filter((t) => t.views > 0).length;
    if (tierCount > 0) parts.push(`${tierCount} rate tier${tierCount === 1 ? "" : "s"}`);
    if (draftCpmMode === "REPLACE") parts.push("higher of the two");
    if (draftTierEval === "COMBINED_BRACKETED") parts.push("combined brackets");
    if (draftTierEval === "COMBINED_FLAT") parts.push("combined flat");
    return parts.join(" · ");
  })();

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
      // Advanced CPM. A threshold of 0 is an unfinished row, not a tier.
      body.cpmTiers = draftCpmTiers
        .filter((t) => t.views > 0)
        .map((t) => ({ views: Math.round(t.views), ratePerUnit: t.ratePerUnit }));
      body.cpmMode = draftCpmMode;
      body.tierEvaluationMode = draftTierEval;
    } else {
      // Lane OFF clears the WHOLE lane: the flat rate, the tier schedule
      // (non-empty tiers alone keep the engine's CPM lane active) AND the
      // cap / minimum-views gates. Leaving cap/min behind used to be masked by
      // the brand page's merge, which nulled them itself; now that the form is
      // authoritative for every pay field it has to do the clearing, and it
      // does it for ALL four call sites rather than just that one. The
      // evaluation mode resets too so COMBINED_FLAT can't linger on a campaign
      // with no CPM lane and silently reprice a future one.
      body.cpmRate = null;
      body.cpmTiers = [];
      body.cpmCapViews = null;
      body.cpmMinViews = null;
      body.cpmMode = draftCpmMode;
      body.tierEvaluationMode = "PER_VIDEO";
    }
    if (bonusOn) {
      body.viewBonuses = draftTiers.filter((t) => t.views > 0 && t.bonus > 0);
      body.viewBonusMode = draftBonusMode;
    } else {
      body.viewBonuses = [];
    }
    // Stack 2 counting rules ride in every body (not a toggle-off lane):
    // the mode is always one of two values, and a blank freeze === inherit.
    // A LOCKED lane is omitted entirely — the caller (the join wizard) has no
    // write path for it and must not appear to offer one.
    if (!countingLocked) {
      body.viewAggregationMode = draftAggMode;
      body.viewFreezeDays =
        draftFreezeDays.trim() === "" ? null : Math.round(Number(draftFreezeDays));
    }
    // Retainer lane clears to (false, null) when OFF — mirroring the CPM
    // lane's clear — so disabling it removes the config server-side. An ARMED
    // lane always carries a positive amount (checkRetainerArmed gates submit),
    // so `retainerEnabled: true, retainerAmount: null` is unreachable here.
    if (!retainerLocked) {
      body.retainerEnabled = retainerOn;
      body.retainerAmount = retainerOn ? num(draftRetainer) : null;
    }
    // Flat rate clears to (false, null) when OFF, mirroring the retainer. An
    // ARMED lane always carries a positive amount (checkFlatRateArmed gates
    // submit), so `flatRateEnabled: true, flatRateAmount: null` is unreachable.
    // Clearing the lane does NOT refund or un-pay anyone already paid — the
    // CampaignFlatRateClaim rows are permanent — it only stops FUTURE creators
    // from earning it.
    if (!flatRateLocked) {
      body.flatRateEnabled = flatRateOn;
      body.flatRateAmount = flatRateOn ? num(draftFlatRate) : null;
    }
    void onSubmit(body);
  };

  const inputCls =
    "w-full bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-lg px-2 py-1.5 text-themed text-xs focus:outline-none transition-all tabular-nums disabled:cursor-not-allowed disabled:text-themed-muted disabled:bg-black/[0.02]";

  /**
   * Segmented-control pill. A LOCKED lane must not read as an interactive blue
   * button, so a frozen "on" pill renders as a neutral filled chip instead.
   * (Whole-form read-only no longer reaches here at all — it returns the
   * summary above rather than a disabled copy of this form.)
   */
  const pillCls = (on: boolean, frozen: boolean) =>
    `px-3 py-1 text-xs whitespace-nowrap transition-colors ${
      on
        ? frozen
          ? "bg-[var(--surface-hover)] text-themed font-medium"
          : "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
        : frozen
          ? "text-themed-dim"
          : "text-themed-muted hover:text-themed"
    } ${frozen ? "cursor-not-allowed" : ""}`;

  /** "Set by the campaign" chip for an individually frozen lane (join flow). */
  const lockNote = (
    <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-wider text-themed-dim">
      <Lock className="w-3 h-3" />
      Set by the UGC deal
    </span>
  );

  // ─── Read-only: a SUMMARY, not a greyed-out form ──────────────────────────
  //
  // Rendering a view-only pay structure as a disabled form was the root of five
  // separate owner complaints at once: every control painted at disabled
  // opacity so nothing had hierarchy and the panel receded; the SELECTED
  // segmented values ("View bonuses", "Highest platform") drawn the same washed
  // grey as the unselected ones beside them, so the information was present and
  // unreadable; and five empty tier rows each spending a full input box, label
  // and placeholder to say nothing.
  //
  // A value that is not editable is DATA, so it is stated as text. That single
  // change collapses the height, restores hierarchy, and lets the selected
  // options carry real ink — a selected value stated as data is not a disabled
  // button, so it needs no colour to look enabled.
  //
  // NOTHING here computes pay. Every figure is the same `initial` value the
  // form would have put in an input, formatted for reading only; the editable
  // branch below is untouched and remains the only thing that can submit.
  //
  // There is deliberately no "view only" banner: this branch renders under a
  // header that already carries either an Edit button (the owner's own
  // campaign) or a "Set by <brand>" chip (a brand-controlled one), and the
  // onboarding step prints its own sentence above the form. A summary sitting
  // beside an Edit affordance does not need to apologise for not being a form.
  if (readOnly) {
    const money = (raw: string): number | null => {
      const n = parseFloat(raw);
      return isNaN(n) || n <= 0 ? null : n;
    };
    const views = (raw: string): number | null => {
      const n = parseInt(raw, 10);
      return isNaN(n) || n <= 0 ? null : n;
    };
    const amt = (n: number) =>
      `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const basePay = money(draftBasePay);
    const minViews = views(draftMinViews);
    const freezeDays = views(draftFreezeDays);
    const cpmRate = money(draftCpmRate);
    const cpmUnit = views(draftCpmUnit) ?? 1000;
    const retainerAmt = money(draftRetainer);
    const flatRateAmt = money(draftFlatRate);
    // Read from `initial`, NOT from draftTiers. draftTiers seeds itself with
    // seedViewBonusTiers() whenever a campaign has no bonuses configured —
    // which is right for an editor (it gives you rows to fill in) and wrong
    // for a summary, because those placeholder thresholds have never been
    // agreed with anyone. Those seeds ARE the five `10000 -> blank` rows the
    // read-only panel used to spend five input boxes on to say nothing.
    //
    // Display ORDER is sorted: the pay engine selects a tier by THRESHOLD and
    // never by array position, so ordering the ladder for reading cannot move
    // a payout — and the stored order is genuinely arbitrary (a live campaign
    // has 1M sitting above 500K), which makes an unsorted ladder unreadable.
    const sortByViews = <T extends { views: number }>(rows: readonly T[]) =>
      rows.filter((t) => t.views > 0).slice().sort((a, b) => a.views - b.views);
    const tiers = sortByViews(initial.viewBonuses);
    const rateTiers = sortByViews(initial.cpmTiers ?? []);
    // A lane is "on" here when it is CONFIGURED, not when the editor would
    // have opened it — bonusOn defaults to true for an unconfigured campaign.
    const bonusConfigured = tiers.length > 0;
    const cpmConfigured = hasCpmValues(initial);

    // Lanes that are OFF are named once, in one line, instead of each spending
    // a greyed-out pill that reads identically whether it is on or off.
    const unused = [
      !cpmConfigured && "CPM",
      !bonusConfigured && "View bonuses",
      !retainerOn && "Retainer",
      !flatRateOn && "One-time flat rate",
    ].filter((x): x is string => typeof x === "string");

    /** Money ink. Semantic success green — see the tile in the panel header. */
    const Money = ({ children }: { children: ReactNode }) => (
      <span className="font-medium tabular-nums text-[var(--color-success)]">{children}</span>
    );

    const Row = ({ label, children }: { label: string; children: ReactNode }) => (
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-[3px]">
        <dt className="w-28 shrink-0 text-xs text-themed-dim">{label}</dt>
        <dd className="min-w-0 flex-1 text-[13px] leading-snug text-themed">{children}</dd>
      </div>
    );

    return (
      <div className="space-y-2">
        <dl className="m-0 divide-y divide-[var(--border)]">
          <Row label="Base pay">
            {basePay !== null ? (
              <>
                <Money>{amt(basePay)}</Money>
                <span className="text-themed-dim"> / video</span>
                {minViews !== null && (
                  <span className="text-themed-dim">
                    {" "}
                    · from <span className="tabular-nums">{minViews.toLocaleString()}</span> views
                  </span>
                )}
              </>
            ) : (
              <span className="text-themed-dim">Not set</span>
            )}
          </Row>

          {bonusConfigured && (
            <Row label="View bonuses">
              {(
                <>
                  <span className="text-themed-muted">
                    {draftBonusMode === "ADD" ? "Adds onto base pay" : "Replaces base pay"}
                  </span>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {tiers.map((t) => (
                      <span
                        key={t.views}
                        className="inline-flex items-baseline gap-1 rounded-md border border-themed bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[11px] tabular-nums"
                      >
                        <span className="text-themed-dim">{fmtViews(t.views)}+</span>
                        <span className="font-medium text-[var(--color-success)]">
                          {t.bonus > 0 ? amt(t.bonus) : "skipped"}
                        </span>
                      </span>
                    ))}
                  </div>
                </>
              )}
            </Row>
          )}

          {cpmConfigured && (
            <Row label="CPM">
              {cpmRate !== null ? (
                <>
                  <Money>{amt(cpmRate)}</Money>
                  <span className="text-themed-dim">
                    {" "}
                    per <span className="tabular-nums">{cpmUnit.toLocaleString()}</span> views
                  </span>
                  <span className="text-themed-muted">
                    {" "}
                    · {draftCpmMode === "REPLACE" ? "higher of the two" : "adds on top"}
                  </span>
                </>
              ) : (
                <span className="text-themed-dim">Rate not set.</span>
              )}
              {(views(draftCpmMin) !== null || views(draftCpmCap) !== null) && (
                <span className="text-themed-dim">
                  {views(draftCpmMin) !== null && (
                    <>
                      {" "}
                      · from{" "}
                      <span className="tabular-nums">
                        {views(draftCpmMin)!.toLocaleString()}
                      </span>{" "}
                      views
                    </>
                  )}
                  {views(draftCpmCap) !== null && (
                    <>
                      {" "}
                      · capped at{" "}
                      <span className="tabular-nums">
                        {views(draftCpmCap)!.toLocaleString()}
                      </span>{" "}
                      views
                    </>
                  )}
                </span>
              )}
              {rateTiers.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {rateTiers.map((t) => (
                    <span
                      key={t.views}
                      className="inline-flex items-baseline gap-1 rounded-md border border-themed bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[11px] tabular-nums"
                    >
                      <span className="text-themed-dim">{fmtViews(t.views)}+</span>
                      <span className="font-medium text-[var(--color-success)]">
                        {amt(t.ratePerUnit)}
                      </span>
                    </span>
                  ))}
                  <span className="self-center text-[11px] text-themed-dim">
                    {draftTierEval === "COMBINED_BRACKETED"
                      ? "combined, brackets"
                      : draftTierEval === "COMBINED_FLAT"
                        ? "combined, flat"
                        : "per video"}
                  </span>
                </div>
              )}
            </Row>
          )}

          <Row label="View counting">
            {draftAggMode === "COMBINED" ? "Combine platforms" : "Highest platform"}
            {freezeDays !== null && (
              <span className="text-themed-dim">
                {" "}
                · freezes after <span className="tabular-nums">{freezeDays}</span> days
              </span>
            )}
          </Row>

          {retainerOn && retainerAmt !== null && (
            <Row label="Per-cycle pay">
              <Money>{amt(retainerAmt)}</Money>
              <span className="text-themed-dim"> every pay cycle, regardless of views</span>
            </Row>
          )}

          {flatRateOn && flatRateAmt !== null && (
            <Row label="One-time pay">
              <Money>{amt(flatRateAmt)}</Money>
              <span className="text-themed-dim"> once, on the first pay cycle</span>
            </Row>
          )}
        </dl>

        {unused.length > 0 && (
          <p className="text-[11px] leading-snug text-themed-dim">
            Not used: {unused.join(" · ")}
          </p>
        )}

        {/* The onboarding step passes its own Continue/Back here. Read-only has
            no default action row — a structure you cannot edit has no save. */}
        {renderActions?.({ submit, saving, invalid })}
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {/* Below here is the EDITABLE form only: `readOnly` returned above with a
          summary, so every control in this branch is live. The wrapper stays a
          fieldset purely to keep the lane fieldsets nested inside one element. */}
      {/* The lanes are split into two GROUPS, always. Stacked (the default)
          the outer `space-y-2.5` sets the same gap between the groups as
          inside them, so the rendering is identical to one flat list — the
          create wizard, onboarding and the JOIN replica see no change at all.
          `laneColumns` then only has to sit the two groups side by side.

          Deliberately a grid and NOT `columns-2`: a CSS multi-column flow
          fragments the boxes it balances, and every money input here hangs its
          "$" off an `absolute` span inside a `relative` wrapper. Fragmenting
          that wrapper stranded the last bonus tier's "$" alone at the top of
          column two — measured, not theorised — and `break-inside-avoid` on
          the descendants did not stop it. Two explicit groups cannot
          fragment. */}
      <fieldset
        className={
          laneColumns
            ? "min-w-0 m-0 p-0 border-0 space-y-2.5 md:space-y-0 md:grid md:grid-cols-2 md:items-start md:gap-x-8"
            : "space-y-2.5 min-w-0 m-0 p-0 border-0"
        }
      >
      <div className="space-y-2.5 min-w-0">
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
          Two-stage narrow-width cascade, shared by every segmented control in
          this form: `flex-wrap` on the ROW drops the control onto its own line
          when it can't sit beside the w-28 label, and `flex-wrap` on the GROUP
          (with shrink left enabled) stacks the pills when even a full line is
          too narrow. A `shrink-0` group only gets stage one, which is why the
          widest control ("Highest platform | Combine platforms", ~309px) still
          overflowed the clipped card edge at a 320px viewport. */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">Bonus lanes</span>
        <div className="inline-flex flex-wrap rounded-lg border border-themed overflow-hidden">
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
              className={pillCls(on, false)}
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

      {/* ── Advanced CPM ────────────────────────────────────────────────────
          The three money-affecting CPM settings. Collapsed by default so the
          common case stays as clean as the owner asked for, but the trigger
          SUMMARISES any non-default value (rate tiers / REPLACE / a combined
          evaluation mode) so a campaign priced on them is never silently
          hiding it behind a closed disclosure. Force-opened while a tier row
          is invalid, so the message below always points at a visible field. */}
      {cpmOn && (
        <div className="rounded-lg border border-themed overflow-hidden">
          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            aria-expanded={advancedExpanded}
            aria-controls={`${uid}-advanced-cpm`}
            className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-themed-muted hover:text-themed transition-colors text-left"
          >
            <ChevronRight
              className={`w-3 h-3 shrink-0 transition-transform ${advancedExpanded ? "rotate-90" : ""}`}
            />
            <span className="shrink-0">Advanced CPM</span>
            {advancedSummary && (
              <span className="ml-auto truncate text-[10px] uppercase tracking-wider text-themed-dim">
                {advancedSummary}
              </span>
            )}
          </button>
          {advancedExpanded && (
            <div
              id={`${uid}-advanced-cpm`}
              className="px-2.5 pb-2.5 pt-0.5 space-y-3 border-t border-themed"
            >
              {/* CPM mode — ADD vs REPLACE. MONEY-AFFECTING: REPLACE makes the
                  total max(base + bonus, CPM) instead of their sum. */}
              <div className="space-y-1.5">
                <span className="block text-[10px] uppercase tracking-wider text-themed-dim">
                  How CPM combines with base pay
                </span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="CPM mode">
                  {(
                    [
                      ["ADD", "Adds on top"],
                      ["REPLACE", "Higher of the two"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setDraftCpmMode(value)}
                      aria-pressed={draftCpmMode === value}
                      className={`text-xs px-2.5 py-1 rounded-lg border whitespace-nowrap transition-colors ${
                        draftCpmMode === value
                          ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)] font-medium"
                          : "border-themed text-themed-muted hover:text-themed"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* CPM rate tiers — threshold → rate above it. */}
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span className="text-[10px] uppercase tracking-wider text-themed-dim">
                    Rate tiers (optional)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftCpmTiers((t) => [...t, { views: 0, ratePerUnit: 0 }])
                    }
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
                  >
                    <Plus className="w-3 h-3 shrink-0" />
                    Add CPM tier
                  </button>
                </div>
                {draftCpmTiers.length === 0 ? (
                  <p className="text-[11px] text-themed-dim leading-snug">
                    No rate tiers. Every view pays the flat CPM rate above.
                  </p>
                ) : (
                  draftCpmTiers.map((tier, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <div className="relative flex-1 min-w-0">
                        <Eye className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3 h-3 text-themed-dim" />
                        <input
                          inputMode="numeric"
                          placeholder="Views"
                          aria-label="CPM tier views threshold"
                          value={tier.views || ""}
                          onChange={(e) =>
                            setDraftCpmTiers((tiers) =>
                              tiers.map((t, j) =>
                                j === i ? { ...t, views: parseInt(e.target.value) || 0 } : t,
                              ),
                            )
                          }
                          className={inputCls + " pl-7"}
                        />
                      </div>
                      <span className="text-themed-dim text-xs shrink-0">→</span>
                      <div className="relative flex-1 min-w-0">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
                        <input
                          inputMode="decimal"
                          placeholder="Rate"
                          aria-label="CPM tier rate per unit"
                          value={tier.ratePerUnit || ""}
                          onChange={(e) =>
                            setDraftCpmTiers((tiers) =>
                              tiers.map((t, j) =>
                                j === i
                                  ? { ...t, ratePerUnit: parseFloat(e.target.value) || 0 }
                                  : t,
                              ),
                            )
                          }
                          className={inputCls + " pl-6"}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftCpmTiers((tiers) => tiers.filter((_, j) => j !== i))
                        }
                        aria-label="Remove CPM tier"
                        className="text-themed-dim hover:text-[var(--color-danger)] transition-colors shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Tier evaluation — only meaningful with rate tiers set.
                  COMBINED_FLAT reprices ALL views at the reached tier's rate
                  retroactively, so the copy spells that out. */}
              <div className="space-y-1.5">
                <span className="block text-[10px] uppercase tracking-wider text-themed-dim">
                  How rate tiers are evaluated
                </span>
                <div
                  className="flex flex-col gap-1"
                  role="group"
                  aria-label="Tier evaluation mode"
                >
                  {(
                    [
                      ["PER_VIDEO", "Per video", "Each video's own views walk the tiers."],
                      [
                        "COMBINED_BRACKETED",
                        "Combined, brackets",
                        "Total period views walk the tiers like tax brackets.",
                      ],
                      [
                        "COMBINED_FLAT",
                        "Combined, flat",
                        "Crossing a tier reprices ALL views at that rate.",
                      ],
                    ] as const
                  ).map(([value, label, help]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setDraftTierEval(value)}
                      aria-pressed={draftTierEval === value}
                      className={`text-left text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${
                        draftTierEval === value
                          ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)]"
                          : "border-themed hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <span
                        className={`block font-medium ${
                          draftTierEval === value ? "text-[var(--link)]" : "text-themed-muted"
                        }`}
                      >
                        {label}
                      </span>
                      <span className="block text-[11px] leading-snug text-themed-dim">
                        {help}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
      {bonusOn && (
        <div className="space-y-1.5">
          {/* `flex-wrap` + `shrink-0`/`whitespace-nowrap` on the button match
              the segmented controls above: without them, at 320px the label
              and the button competed for one line and "+ Add tier" broke into
              three stacked lines ("+" / "Add" / "tier"). */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span className="text-xs text-themed-dim">
              View bonuses, and a blank pay skips a tier
            </span>
            <button type="button" onClick={() => setDraftTiers((t) => [...t, { views: 0, bonus: 0 }])} className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors">
              <Plus className="w-3 h-3 shrink-0" />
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
                  // useId-scoped: a hardcoded name made every concurrently
                  // mounted editor share one radio group (MINOR 1).
                  name={`${uid}-viewBonusMode`}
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
              <button type="button" onClick={() => setDraftTiers((tiers) => tiers.filter((_, j) => j !== i))} aria-label={`Remove ${fmtViews(tier.views)} views tier`} className="text-themed-dim hover:text-[var(--color-danger)] transition-colors shrink-0">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      </div>
      <div className="space-y-2.5 min-w-0">
      {/* Stack 2 — how a cross-platform video's per-platform views are counted.
          `disabled` per-lane (not via the outer fieldset) so the JOIN wizard
          can freeze this lane while the rest of the step stays editable. */}
      <fieldset disabled={countingLocked} className="space-y-2.5 min-w-0 m-0 p-0 border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">View counting</span>
        <div className="inline-flex flex-wrap rounded-lg border border-themed overflow-hidden">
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
              className={pillCls(draftAggMode === mode, countingLocked)}
            >
              {label}
            </button>
          ))}
        </div>
        {countingLocked && lockNote}
      </div>

      <div className="flex items-center gap-2">
        <label className="text-xs text-themed-dim shrink-0 w-28">Freeze after (days)</label>
        <div className="relative flex-1 max-w-[120px]">
          {/* The field carries 14 as a real prefilled VALUE (owner request),
              so the placeholder only ever shows once a user clears it — at
              which point "Default" is exactly right: blank submits null and
              the campaign inherits the admin site setting. */}
          <input inputMode="numeric" placeholder="Default" aria-label="View freeze days" value={draftFreezeDays} onChange={(e) => setDraftFreezeDays(e.target.value)} className={inputCls} />
        </div>
      </div>
      </fieldset>

      {/* Retainer — a fixed per-cycle amount paid regardless of views */}
      <fieldset disabled={retainerLocked} className="space-y-2.5 min-w-0 m-0 p-0 border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">Per-cycle pay</span>
        <div className="inline-flex flex-wrap rounded-lg border border-themed overflow-hidden">
          <button
            type="button"
            onClick={() => setRetainerOn((v) => !v)}
            aria-pressed={retainerOn}
            className={pillCls(retainerOn, retainerLocked)}
          >
            Retainer
          </button>
        </div>
        {retainerLocked && lockNote}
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

      {/* Flat rate — a ONE-TIME amount, paid once per creator and never again.
          Its own fieldset (not folded into the retainer's) so the join wizard
          can freeze it independently, exactly like the two lanes above. */}
      <fieldset disabled={flatRateLocked} className="space-y-2.5 min-w-0 m-0 p-0 border-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-themed-dim w-28 shrink-0">One-time pay</span>
        <div className="inline-flex flex-wrap rounded-lg border border-themed overflow-hidden">
          <button
            type="button"
            onClick={() => setFlatRateOn((v) => !v)}
            aria-pressed={flatRateOn}
            className={pillCls(flatRateOn, flatRateLocked)}
          >
            Flat rate
          </button>
        </div>
        {flatRateLocked && lockNote}
      </div>

      {flatRateOn && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <label className="text-xs text-themed-dim shrink-0 w-28">Amount (once)</label>
            <div className="relative flex-1 max-w-[120px]">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
              <input inputMode="decimal" placeholder="0.00" aria-label="Flat rate amount" value={draftFlatRate} onChange={(e) => setDraftFlatRate(e.target.value)} className={inputCls + " pl-6"} />
            </div>
          </div>
          {/* Spell out the once-only contract: this is the ONLY thing that
              distinguishes this lane from the retainer directly above it, and
              a brand who misreads it over-commits real money. */}
          <p className="text-[11px] text-themed-dim leading-snug">
            Paid <strong className="font-medium">once</strong> to each active roster member, on
            their first pay cycle, then never again. Not per cycle, not per video.
          </p>
        </div>
      )}
      </fieldset>

      </div>
      </fieldset>

      {invalidMessage && (
        <p className="text-xs text-[var(--color-warning)]" role="alert">
          {invalidMessage}
        </p>
      )}

      {renderActions ? (
        renderActions({ submit, saving, invalid })
      ) : (
        <div className="flex items-center justify-end gap-2">
          {onCancel && (
            <button type="button" onClick={onCancel} disabled={saving} className="text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
              Cancel
            </button>
          )}
          <button type="button" onClick={submit} disabled={saving} className="inline-flex items-center gap-1.5 text-xs text-[var(--color-success)] hover:text-[var(--color-success)] border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
            <Check className="w-3.5 h-3.5" />
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}
