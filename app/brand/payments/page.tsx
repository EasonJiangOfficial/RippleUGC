"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { payoutRowDisabledReason } from "@/lib/brand/payout-row-status";
import { GlassCard } from "@/components/ui/GlassCard";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { DateField } from "@/components/ui/DateField";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { motion, AnimatePresence } from "framer-motion";
import {
  DollarSign,
  Clock,
  AlertOctagon,
  RefreshCw,
  CheckCircle2,
  Send,
  CreditCard,
  Banknote,
  ArrowRightLeft,
  Landmark,
  Calendar,
  ChevronDown,
  ChevronUp,
  Camera,
  Download,
  Lock,
  Plus,
  Save,
  Trash2,
  Info,
  TrendingUp,
} from "lucide-react";
import { format } from "date-fns";
import {
  CUSTOM_CYCLE_MAX_DAYS,
  customCycleTooLong,
  isPresetFrequency,
  presetCycleEndYmd,
  type PayCycleCreateFrequency,
} from "@/lib/pay-cycle-dates";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { MaturityHeldNotice } from "@/components/brand/MaturityHeldNotice";
import { PayStructureForm } from "@/components/campaigns/PayStructureForm";
import {
  PayNowModal,
  type PayNowPaymentRecord,
  type PayNowKind,
} from "@/components/brand/PayNowModal";
import { BrandFundingSection } from "@/components/brand/BrandFundingSection";
// PayoutMethodSelector card removed from this page (owner, 2026-07-22) — the
// per-creator payout table (PaymentsCreatorRoster) is now the only rail control.
import { PaymentsCreatorRoster } from "@/components/brand/PaymentsCreatorRoster";
import { AddPaymentModal } from "@/components/brand/AddPaymentModal";
import { DaysOfMonthPicker } from "@/components/brand/DaysOfMonthPicker";
import {
  deriveConnectAutoPay,
  closeCycleButtonLabel,
  type ResolvedPayoutRoute,
} from "@/lib/brand/close-cycle-label";
import { PayCycleDispatchNotice } from "@/components/brand/PayCycleDispatchNotice";
import { CloseCycleConfirmModal } from "@/components/brand/CloseCycleConfirmModal";

// Weekday labels indexed by the JS getUTCDay convention (0=Sunday). The
// anchor selectors list Monday first because cycles default to Monday starts.
const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

/** Ordinal day-of-month label, e.g. 1 -> "1st", 22 -> "22nd". */
function ordinalDay(day: number): string {
  const mod10 = day % 10;
  const mod100 = day % 100;
  if (mod10 === 1 && mod100 !== 11) return `${day}st`;
  if (mod10 === 2 && mod100 !== 12) return `${day}nd`;
  if (mod10 === 3 && mod100 !== 13) return `${day}rd`;
  return `${day}th`;
}

// ─── Types ──────────────────────────────────────────────────────────────────

interface PaymentRecord {
  id: string;
  brandId: string;
  creatorId: string;
  campaignId: string;
  amount: number;
  currency: string;
  method: string;
  provider: string | null;
  status: string;
  referenceId: string | null;
  /** Wise/PayPal provider payout id. Present on a Wise row means a transfer was
   *  created at Wise (Codex G3(d) — gates FAILED-retry). */
  providerPayoutId: string | null;
  approvedAt: string | null;
  sentAt: string | null;
  confirmedAt: string | null;
  /** Free-form note on manually recorded payments (display-only). */
  note: string | null;
  createdAt: string;
  // creator/campaign are NULL on a DETACHED payment — the creator (or the
  // campaign) was deleted, so its FK was SET NULL and the Payment survives for
  // audit. A deleted creator's identity is preserved in the deleted*Snapshot
  // fields below (captured at delete time in lib/user-delete.ts).
  creator: { id: string; name: string | null; email: string } | null;
  campaign: { id: string; name: string } | null;
  deletedCreatorName: string | null;
  deletedCreatorEmail: string | null;
  deletedBrandName: string | null;
  deletedBrandEmail: string | null;
}

// Codex G3(d)(F4): retry-gating lives in a pure, unit-tested helper. Widened to
// PayoutRowStatusInput so it accepts BOTH a Payment and a maturity-payment row
// (both carry status/provider/providerPayoutId).
const disabledReason = (p: {
  status: string;
  provider: string | null;
  providerPayoutId: string | null;
}): string | null => payoutRowDisabledReason(p);

/**
 * A PayCycleMaturityPayment row as returned by GET /api/brand/maturity-payments.
 * Structurally a near-superset of the table-relevant PaymentRecord fields (its
 * `method` is nullable — a maturity payment may not carry one). Rendered in the
 * SAME "All Payments" table, tagged with a kind so the row actions and the
 * PayNowModal target route to the maturity-window payout endpoints.
 */
interface MaturityPaymentRecord {
  id: string;
  brandId: string | null;
  creatorId: string | null;
  amount: number;
  currency: string;
  method: string | null;
  provider: string | null;
  status: string;
  referenceId: string | null;
  providerPayoutId: string | null;
  note: string | null;
  createdAt: string;
  creator: { id: string; name: string | null; email: string } | null;
  campaign: { id: string; name: string } | null;
  /** Rolling settlement — the ORIGIN cycle window this top-up was earned in,
   * used to attribute + visually distinguish it in the table. */
  originCycle: { periodStart: string; periodEnd: string } | null;
  deletedCreatorName: string | null;
  deletedCreatorEmail: string | null;
  deletedBrandName: string | null;
  deletedBrandEmail: string | null;
}

/** A unified "All Payments" table row: either a Payment or a maturity payment,
 * discriminated by `rowKind` so per-kind actions stay correct. */
type AllPaymentRow =
  | ({ rowKind: "PAYMENT" } & PaymentRecord)
  | ({ rowKind: "MATURITY_PAYMENT" } & MaturityPaymentRecord);

interface PaymentSummary {
  totalPaid: number;
  totalPending: number;
  totalFailed: number;
}

interface PaymentsResponse {
  payments: PaymentRecord[];
  summary: PaymentSummary;
}

interface MaturityPaymentsResponse {
  maturityPayments: MaturityPaymentRecord[];
}

interface PayCycleData {
  dispatchPending?: boolean;
  canRetryWiseBatch?: boolean;
  id: string;
  campaignId: string;
  frequency: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  totalAmount: number;
  totalOwed: number;
  closedAt: string | null;
  campaign: { name: string; color: string };
  entries: unknown[];
  /**
   * Most-recent "Snapshot views now" freeze — proof of the views counted at
   * pay time. null until the brand presses the button on this cycle.
   */
  latestViewSnapshot: {
    id: string;
    capturedAt: string;
    totalViews: number;
    totalOwed: number;
  } | null;
  /**
   * Pay stack 3 — only present on a CLOSED cycle whose campaign was on
   * MATURITY_WINDOW mode at close time. PENDING = window still open, no wave
   * has paid yet; PARTIAL = window still open and at least one rolling wave has
   * already paid a top-up (keeps accruing); READY = the window ended with a
   * positive top-up ready to confirm; HELD = a wave found insufficient escrow,
   * retry after funding; SETTLED = fully paid out (terminal); SKIPPED = the
   * window ended with nothing ever owed (terminal, no action).
   */
  maturitySettlement: {
    id: string;
    status: "PENDING" | "PARTIAL" | "READY" | "HELD" | "SETTLED" | "SKIPPED";
    windowEndsAt: string;
    /** The OUTSTANDING wave's incremental figure — what a READY prompt asks the
     * brand to confirm, or what a HELD wave could not fund. It is NOT a running
     * total: a settlement that paid $50 then $30 terminalises with 0 here. */
    totalDeltaCents: number | null;
    /** CUMULATIVE cents whose payout has actually been SENT/CONFIRMED across
     * every wave of this settlement. The ONLY field that may be labelled
     * "paid" — reading `totalDeltaCents` there printed "$0.00" for windows that
     * had paid real money, and the earlier "every non-FAILED row" figure went
     * the other way, printing "$80.00 settled" over rows nobody had dispatched
     * yet (every maturity payment is born PENDING). */
    paidOutCents: number;
    /** Dispatched, but the PROVIDER never confirmed funding (an AMBIGUOUS Wise/
     * PayPal outcome, or the emergency stop halting a transfer before funding).
     * The money may or may not have moved, so it is reported as reconciling and
     * NEVER folded into "paid out" — it used to be, purely because the row's
     * status is SENT. */
    reconcilingCents: number;
    /** Minted and owed but not yet dispatched (PENDING/APPROVED). Real money the
     * brand is committed to — shown as "awaiting payout", never as paid. */
    awaitingPayoutCents: number;
    /** Cents whose payout FAILED definitively and was reversed. The creator is
     * still owed this. Non-zero here is what stops the terminal zero-state from
     * claiming "nothing additional owed" over an unpaid debt. */
    failedCents: number;
    /** WHY this settlement is HELD — "NO_ACCOUNT" | "FROZEN" | "INSUFFICIENT",
     * or null for a hold recorded before provenance existed. Rendered via
     * `describeMaturityHeldReason`, which maps null/unrecognised to an explicit
     * unknown state rather than assuming the common cause. NEVER branch on this
     * with a bare `=== "FROZEN"` style check that silently treats null as
     * "insufficient" — that is the exact bug this field exists to fix. */
    heldReason: string | null;
  } | null;
  /**
   * Rolling settlement — live extra earnings accrued on this closed cycle's
   * posts SINCE close, computed on read (only present while the window is open
   * with a positive delta). Shown as a distinct "still earning" section on the
   * cycle card and paid out as the next wave when a later cycle closes.
   */
  maturityAccrual?: {
    totalDeltaCents: number;
    entries: { creatorId: string; name: string | null; deltaCents: number }[];
    originCycle: { periodStart: string; periodEnd: string };
  } | null;
}

interface CampaignOption {
  id: string;
  name: string;
  color: string;
  /** WEEKLY | BIWEEKLY | MONTHLY | DAYS_OF_MONTH when auto cycles are on, else null. */
  payCycleFrequency?: string | null;
  payCycleAnchorDay?: number | null;
  payCycleAnchorDays?: number[] | null;
  /**
   * True for the brand's own program campaign (userId === brandId). Creator
   * copies inherit payCycleFrequency for display, but auto cycles only mint
   * on the program campaign — gate auto-cycle UI on this flag.
   */
  isProgramCampaign?: boolean;
}

interface ViewBonus {
  views: number;
  bonus: number;
}

/** One marginal CPM tier: views at/above `views` pay `ratePerUnit` per unit. */
interface CpmTier {
  views: number;
  ratePerUnit: number;
}

type PayCycleFrequency =
  | "NONE"
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "DAYS_OF_MONTH";
type ViewBonusMode = "REPLACE" | "ADD";
type CpmMode = "ADD" | "REPLACE";
type TierEvaluationMode = "PER_VIDEO" | "COMBINED_BRACKETED" | "COMBINED_FLAT";
/**
 * Which bonus lanes ride on top of base pay. Freely combinable (owner
 * 2026-07-22): view bonuses, CPM, BOTH, or neither.
 */
type BonusType = "NONE" | "VIEW_BONUSES" | "CPM" | "BOTH";
// Stack 2: how a cross-platform video group's views feed pay math.
type ViewAggregationMode = "HIGHEST" | "COMBINED";
// Pay stack 3: cycle payout maturity window mode.
type CyclePayoutMode = "CYCLE_ONLY" | "MATURITY_WINDOW";

interface PaymentSettings {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[];
  viewBonusMode: ViewBonusMode;
  // CPM component. cpmRate is $ per cpmViewUnit views; cpmCapViews bounds
  // the flat-rate segment; cpmTiers pay marginally above thresholds.
  // Freely combinable with view bonuses (owner 2026-07-22) — a deal may
  // activate either lane, both, or neither on top of base pay.
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[];
  // ADD = CPM pays on top of base pay; REPLACE = the creator earns the
  // higher of base pay or CPM.
  cpmMode: CpmMode;
  // CPM starts counting after this many views (null/0 = from the first view).
  cpmMinViews: number | null;
  // How the CPM rate TIERS are evaluated across the creator's period videos:
  // PER_VIDEO (each video alone) | COMBINED_BRACKETED (cumulative, marginal) |
  // COMBINED_FLAT (cumulative, retroactive once a threshold is crossed).
  tierEvaluationMode: TierEvaluationMode;
  payCycleFrequency: PayCycleFrequency;
  // Auto-cycle anchors. null = never configured (legacy rolling cycles).
  // MONTHLY uses the day-of-month (1-28); WEEKLY/BIWEEKLY use the weekday
  // (getUTCDay 0-6); DAYS_OF_MONTH uses payCycleAnchorDays (1-31, e.g.
  // [10,20,30]). Saving the settings persists the displayed default.
  payCycleAnchorDay: number | null;
  payCycleAnchorWeekday: number | null;
  payCycleAnchorDays: number[];
  // Stack 2: HIGHEST (default, today) = a video group's best platform's
  // count is its payable views; COMBINED = the platforms' counts sum.
  viewAggregationMode: ViewAggregationMode;
  // Stack 2: per-campaign view counting window in days (1-365).
  // null = inherit the platform-wide setting.
  viewFreezeDays: number | null;
  // Stack 2: fixed per-creator-per-cycle retainer, paid at cycle close to
  // every active roster member (zero-post creators included; no proration).
  retainerEnabled: boolean;
  retainerAmount: number | null;
  // One-time flat rate: a SINGLE payment per creator per campaign — not per
  // cycle like the retainer, not per video like base pay.
  flatRateEnabled: boolean;
  flatRateAmount: number | null;
  // Pay stack 3: cycle payout maturity window. null = inherit the platform
  // default (currently MATURITY_WINDOW/14, admin-configurable).
  cyclePayoutMode: CyclePayoutMode | null;
  maturityWindowDays: number | null;
}

type ActiveTab = "cycles" | "payments";

// Module scope, not inline in the JSX: a fresh array literal on every render
// makes `Tabs`' `items` a new reference each pass for no reason.
const PAYMENTS_TABS: readonly TabItem<ActiveTab>[] = [
  { id: "cycles", label: "Pay Cycles" },
  { id: "payments", label: "Payments" },
];

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatCurrency(amount: number, currency: string = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

function fmtMoneyShort(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** The Connect fee breakdown carried by a route:"CONNECT"/"MIXED" preview (Int cents). */
interface FundingPreview {
  breakdown: {
    creatorAmountCents: number;
    achFeeCents: number;
    payoutFeesCents: number;
    crossBorderFeesCents: number;
    fxEstimateCents: number;
  };
  totalDebitCents: number;
  /** Per-creator rails: how many creators the Connect plan WILL fund. */
  fundableCount?: number;
  /** Phase D (G11): the immutable-plan digest to echo back at close (exact plan bind). */
  planDigest?: string;
}

/** Per-creator rails: the per-rail split counts the preview resolved. */
interface RailSummary {
  wiseCount: number;
  stripeCount: number;
  manualCount: number;
  autoOffCount?: number;
  /** Creators with NO payout rail set at all (owner ruling, 2026-07-23). */
  unsetCount?: number;
}

/** The Wise-eligible split carried by a WISE_BATCH / LEGACY_MANUAL preview. */
interface WiseSplit {
  wiseEligibleTotalCents: number;
  eligibleCount: number;
  ineligibleCount: number;
  // K-3 (F-I2): the eligible-SET digest to echo back at close (exact set + cents bind).
  digest?: string;
  // Phase C / §4.1: the WISE_BATCH balance observation. balanceState drives the modal's
  // "Close and Pay Cycle" (sufficient) vs DISABLED (insufficient|unknown) contract;
  // availableBalanceCents is the observed available USD balance in cents (null on probe fail).
  balanceState?: "sufficient" | "insufficient" | "unknown";
  availableBalanceCents?: number | null;
}

/**
 * The route-discriminated close-confirm funding-preview payload (GET
 * .../funding-preview). `route` mirrors the server's per-creator partition
 * decision so the modal copy tracks what the close ACTUALLY does — there is no
 * single "chosen method" to fall back on (rail is per-creator only).
 */
interface FundingPreviewResponse extends Partial<FundingPreview>, Partial<WiseSplit> {
  route?: ResolvedPayoutRoute;
  /** Per-creator rails: the per-rail split counts (every route carries them). */
  railSummary?: RailSummary;
  /** MIXED route: the two lanes' payloads, nested. */
  connect?: {
    breakdown: FundingPreview["breakdown"] | null;
    totalDebitCents: number;
    fundableCount?: number;
    planDigest?: string;
  };
  wise?: WiseSplit;
}

/**
 * Format a pay-cycle boundary WITHOUT timezone drift.
 *
 * periodStart / periodEnd are stored as UTC midnights — auto cycles via
 * `Date.UTC(...)` (lib/pay-cycle-dates.ts) and custom cycles via
 * `new Date("yyyy-MM-dd")` (also UTC midnight). date-fns `format` renders in
 * the browser's LOCAL timezone, so a viewer west of UTC (e.g. US Eastern) saw
 * the 10th's UTC-midnight land on the 9th — which is exactly why the Axle
 * cycles read "Jun 29 to Jul 9" instead of the configured "Jun 30 to Jul 10"
 * paydays. Re-anchor the UTC calendar Y/M/D onto local midnight before
 * formatting so the intended DAYS_OF_MONTH anchor (10th/20th/30th) shows
 * exactly, regardless of the viewer's timezone.
 */
function formatUtcCalendarDate(iso: string, fmtStr: string): string {
  const d = new Date(iso);
  const local = new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return format(local, fmtStr);
}

/**
 * True once we are on/after a cycle's payday (now >= periodEnd). The capture-
 * anchored "count views through now" option only appears from payday onward —
 * before then, extending the window would count views a full period early.
 */
function isPayCyclePayday(
  cycle: Pick<PayCycleData, "periodEnd">,
  nowMs: number = Date.now(),
): boolean {
  return nowMs >= Date.parse(cycle.periodEnd);
}

function formatCycleRange(cycle: Pick<PayCycleData, "periodStart" | "periodEnd">): string {
  return `${formatUtcCalendarDate(cycle.periodStart, "MMM d")} to ${formatUtcCalendarDate(
    cycle.periodEnd,
    "MMM d, yyyy",
  )}`;
}

function getStatusBadgeVariant(status: string): BadgeProps["variant"] {
  const map: Record<string, BadgeProps["variant"]> = {
    PENDING: "warning",
    APPROVED: "default",
    SENT: "success",
    CONFIRMED: "success",
    FAILED: "error",
  };
  return map[status] ?? "glass";
}

/**
 * Wrong-cycle guardrail — real production incident (see CLAUDE.md): payday
 * auto-creates the NEXT cycle, which sorts to the top of the periodEnd-DESC
 * list while nearly empty. A brand can click "Snapshot views now" / "Close
 * Pay Cycle & Pay" on that brand-new cycle while the actually-completed
 * cycle sits OPEN right below with nothing to flag the mismatch.
 *
 * Trap condition for a target cycle `target` at click time:
 *  - `target` just started: now - periodStart < 48h (strict <, so exactly
 *    48h does NOT trap).
 *  - AND another OPEN cycle `O` exists whose periodEnd <= now (completed,
 *    but still open) — periodEnd === now counts as completed.
 * When multiple candidates qualify, suggest the one with the LATEST
 * periodEnd. Returns null when no trap applies (identical, byte-for-byte,
 * to a no-op guardrail).
 */
const WRONG_CYCLE_JUST_STARTED_MS = 48 * 60 * 60 * 1000;

function findWrongCycleSuggestion(
  target: PayCycleData,
  allCycles: PayCycleData[],
): PayCycleData | null {
  const now = Date.now();
  const targetStart = Date.parse(target.periodStart);
  if (!(now - targetStart < WRONG_CYCLE_JUST_STARTED_MS)) return null;

  const candidates = allCycles.filter(
    (c) =>
      c.id !== target.id &&
      c.status === "OPEN" &&
      Date.parse(c.periodEnd) <= now,
  );
  if (candidates.length === 0) return null;

  return candidates.reduce((latest, c) =>
    Date.parse(c.periodEnd) > Date.parse(latest.periodEnd) ? c : latest,
  );
}

function cycleStatusBadge(status: string) {
  switch (status) {
    case "OPEN":
      return <Badge variant="warning">Open</Badge>;
    case "CLOSED":
      return <Badge variant="default">Closed</Badge>;
    case "PAID":
      return <Badge variant="success">Paid</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

function getMethodIcon(method: string) {
  switch (method) {
    case "PAYPAL":
      return CreditCard;
    case "WISE":
      return ArrowRightLeft;
    case "GUSTO":
      return Banknote;
    case "WIRE":
      return Landmark;
    default:
      return CreditCard;
  }
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function BrandCreatorPaymentsPage() {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<ActiveTab>("cycles");

  // Whether closing a cycle will auto-pay creators via Stripe Connect. TRUE only
  // when the global toggle is ON (funding-source GET responds OK) AND this brand
  // has an ACTIVE Connect funding source. Reuses the same probe BrandFundingSection
  // uses so the button label can never disagree with the funding card.
  const [connectAutoPay, setConnectAutoPay] = useState(false);
  // Codex D9: the auto-pay label is only trustworthy if it reflects the CURRENT
  // server decision. Probing once on mount lets it drift: connecting/disconnecting
  // the bank in the funding card, or an admin flipping the global toggle while the
  // page is open, would leave the "Close Cycle" vs "Close & Pay" label — and the
  // modal copy — disagreeing with what the server actually does on close. So the
  // probe is a reusable callback re-run on mount, whenever the close modal opens
  // (fresh decision at the moment of truth), and after any funding-source change.
  const refreshConnectAutoPay = useCallback(async () => {
    try {
      const res = await fetch("/api/stripe/connect/funding-source", {
        method: "GET",
      });
      if (!res.ok) {
        setConnectAutoPay(false);
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        status?: string | null;
      } | null;
      setConnectAutoPay(
        deriveConnectAutoPay({ ok: true, status: body?.status ?? null }),
      );
    } catch {
      setConnectAutoPay(false);
    }
  }, []);

  useEffect(() => {
    void refreshConnectAutoPay();
  }, [refreshConnectAutoPay]);

  // `User.brandPayoutMethod` is VESTIGIAL for payout ROUTING (owner ruling,
  // 2026-07-23 — rail is per-creator only, no brand-level default; see
  // lib/payout/rail-resolution.ts). This state is read ONLY to pick which
  // funding-SOURCE card BrandFundingSection shows by default (Wise integrations
  // vs the Stripe ACH bank card) — a display convenience, never a money-routing
  // decision. Loaded from GET /api/brand/payout-method.
  const [payoutMethod, setPayoutMethod] = useState<"STRIPE_CONNECT" | "WISE">(
    "STRIPE_CONNECT",
  );
  const [hasConnectedWise, setHasConnectedWise] = useState(false);
  const [hasActiveConnectFunding, setHasActiveConnectFunding] = useState(false);
  // Admin kill-switch-resolved rail availability (Codex F1). Default true so a
  // failed/pending fetch never fabricates an "unavailable" warning.
  const [stripeConnectEnabled, setStripeConnectEnabled] = useState(true);
  const [wisePayoutsEnabled, setWisePayoutsEnabled] = useState(true);
  // NOTE: the old `wiseConnectRevealed` state + `revealWiseConnect` callback are
  // gone. They existed to reveal the Wise connect card from a "Connect Wise first"
  // chip on PayoutMethodSelector, which stopped being rendered here (owner,
  // 2026-07-22/23). With no caller, the flag stayed false forever and brands had
  // NO way to connect Wise. BrandFundingSection now mounts that card
  // unconditionally, so no reveal state is needed.
  // Mirror for the opposite rail: a WISE-selected brand's
  // PaymentIntegrationsCard now carries a Stripe row (owner request
  // 2026-07-23, per-creator Stripe/Wise rails from #959 made the missing
  // Stripe option confusing). Clicking its Connect/Manage action reveals the
  // real ConnectBankCard alongside the Wise card and scrolls to it.
  const [stripeConnectRevealed, setStripeConnectRevealed] = useState(false);
  const revealStripeConnect = useCallback(() => {
    setStripeConnectRevealed(true);
    if (typeof document !== "undefined") {
      document
        .getElementById("brand-funding-source")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);
  const refreshPayoutMethod = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/payout-method");
      if (!res.ok) return;
      const body = (await res.json().catch(() => null)) as {
        method?: "STRIPE_CONNECT" | "WISE";
        hasConnectedWise?: boolean;
        hasActiveConnectFunding?: boolean;
        stripeConnectEnabled?: boolean;
        wisePayoutsEnabled?: boolean;
      } | null;
      if (!body) return;
      if (body.method === "STRIPE_CONNECT" || body.method === "WISE") {
        setPayoutMethod(body.method);
      }
      setHasConnectedWise(Boolean(body.hasConnectedWise));
      setHasActiveConnectFunding(Boolean(body.hasActiveConnectFunding));
      // Absent (older server / parse fail) → assume enabled (fail-open on a hint).
      setStripeConnectEnabled(body.stripeConnectEnabled !== false);
      setWisePayoutsEnabled(body.wisePayoutsEnabled !== false);
    } catch {
      /* leave defaults — the card just shows STRIPE_CONNECT selected */
    }
  }, []);
  useEffect(() => {
    void refreshPayoutMethod();
  }, [refreshPayoutMethod]);

  // Payments state
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  // Maturity-window top-up payouts, listed from the dedicated route and merged
  // into the same "All Payments" table.
  const [maturityPayments, setMaturityPayments] = useState<MaturityPaymentRecord[]>([]);
  const [summary, setSummary] = useState<PaymentSummary>({
    totalPaid: 0,
    totalPending: 0,
    totalFailed: 0,
  });
  const [paymentsError, setPaymentsError] = useState("");
  const [paymentsLoading, setPaymentsLoading] = useState(true);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  // The Pay Now modal target carries its rail KIND so a maturity row posts to
  // the maturity payout routes, a Payment row to the per-Payment routes.
  const [payNowTarget, setPayNowTarget] = useState<
    { record: PayNowPaymentRecord; kind: PayNowKind } | null
  >(null);

  // Pay cycles state
  const [payCycles, setPayCycles] = useState<PayCycleData[]>([]);
  // A committed close is monotonic even if an older list GET arrives later.
  const committedCloses = useRef(new Map<string, boolean>());
  const cycleReadVersion = useRef(0);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [cyclesLoading, setCyclesLoading] = useState(true);
  const [cycleFilter, setCycleFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [confirmCloseCycle, setConfirmCloseCycle] =
    useState<PayCycleData | null>(null);
  // Wrong-cycle guardrail warning — shown BEFORE the snapshot POST or the
  // close-confirm modal when the trap condition holds (see
  // findWrongCycleSuggestion above). null = no warning showing.
  const [wrongCycleWarning, setWrongCycleWarning] = useState<{
    action: "snapshot" | "close";
    target: PayCycleData;
    suggested: PayCycleData;
  } | null>(null);

  // Codex D9: re-probe at the moment the close-confirm modal opens, so the button
  // label and modal copy reflect the server's fresh routing decision even if the
  // funding state or global toggle changed since the page mounted.
  useEffect(() => {
    if (confirmCloseCycle) void refreshConnectAutoPay();
  }, [confirmCloseCycle, refreshConnectAutoPay]);

  // Close-confirm preview (Codex F1). Fetched whenever the modal opens — for BOTH
  // rails, not just Connect — so the modal copy derives from the server's RESOLVED
  // route (CONNECT / WISE_BATCH / LEGACY_MANUAL) instead of the chosen method. The
  // Connect fee breakdown lives under a route:"CONNECT" response; a WISE_BATCH
  // response carries the Wise-eligible split; a LEGACY_MANUAL response means the
  // chosen rail's prerequisites lapsed and this close auto-pays NOBODY. Purely
  // informational — a failed/empty fetch never blocks close (route stays null).
  const [fundingPreview, setFundingPreview] = useState<FundingPreview | null>(
    null,
  );
  const [resolvedRoute, setResolvedRoute] = useState<ResolvedPayoutRoute | null>(
    null,
  );
  const [wiseSplit, setWiseSplit] = useState<WiseSplit | null>(null);
  // Per-creator rails: the per-rail split summary the modal renders.
  const [railSummary, setRailSummary] = useState<RailSummary | null>(null);
  const [fundingPreviewLoading, setFundingPreviewLoading] = useState(false);
  // Codex G14: a GENUINE preview failure (5xx/network) — as opposed to a 404 "no
  // fundable creators / not found" which is a legitimate no-debit result. Used to
  // BLOCK a close on an auto-debit route when we couldn't confirm the numbers.
  const [previewError, setPreviewError] = useState(false);
  // §4.1 "409 drift on close": set to the re-preview copy when the close 409s because the
  // cycle drifted since preview. Shown as a banner + DISABLES the CTA until a fresh preview
  // supersedes it (cleared when the re-fetched preview lands).
  const [driftMessage, setDriftMessage] = useState<string | null>(null);
  // Bumped to force a re-fetch of the preview for the SAME cycle (after a 409 drift,
  // or the manual "Retry" affordance) without closing the modal.
  const [previewNonce, setPreviewNonce] = useState(0);
  useEffect(() => {
    if (!confirmCloseCycle) {
      setFundingPreview(null);
      setResolvedRoute(null);
      setWiseSplit(null);
      setRailSummary(null);
      setPreviewError(false);
      setDriftMessage(null);
      setFundingPreviewLoading(false);
      return;
    }
    const cycleId = confirmCloseCycle.id;
    let cancelled = false;
    setFundingPreview(null);
    setResolvedRoute(null);
    setWiseSplit(null);
    setRailSummary(null);
    setPreviewError(false);
    setFundingPreviewLoading(true);
    (async () => {
      try {
        const res = await fetch(
          `/api/brand/pay-cycles/${cycleId}/funding-preview`,
        );
        if (!res.ok) {
          // Fix-round H (F1): NEVER treat a non-ok preview as "safe" on an auto-debit
          // rail. The server now returns 200 WITH the resolved route even when nothing
          // is fundable (a genuine no-debit CONNECT close), so a non-ok response here is
          // a REAL failure to confirm the numbers (not-found / 5xx / network) — block the
          // auto-debit close with a retry affordance (the block is gated on the rail
          // auto-paying, so a LEGACY_MANUAL close is never blocked). The authoritative
          // guard is still server-side: a real debit without a fresh echo 409s.
          if (!cancelled) setPreviewError(true);
          return;
        }
        const body = (await res.json().catch(() => null)) as
          | FundingPreviewResponse
          | null;
        if (cancelled || !body) return;
        setResolvedRoute(body.route ?? null);
        setRailSummary(body.railSummary ?? null);
        if (body.route === "CONNECT" && body.breakdown) {
          setFundingPreview({
            breakdown: body.breakdown,
            totalDebitCents: body.totalDebitCents ?? 0,
            fundableCount: body.fundableCount,
            // Phase D (G11): carry the plan digest so the close echoes it back
            // for the exact per-creator plan bind.
            planDigest: body.planDigest,
          });
        }
        if (typeof body.wiseEligibleTotalCents === "number") {
          setWiseSplit({
            wiseEligibleTotalCents: body.wiseEligibleTotalCents,
            eligibleCount: body.eligibleCount ?? 0,
            ineligibleCount: body.ineligibleCount ?? 0,
            // K-3: carry the SET digest so the close echoes it back for the exact bind.
            digest: body.digest,
            // §4.1: the balance observation drives the modal's sufficient / blocked state.
            balanceState: body.balanceState,
            availableBalanceCents: body.availableBalanceCents,
          });
        }
        // Per-creator rails (MIXED): the two lanes arrive nested — hydrate BOTH
        // the Connect preview and the Wise split so the modal renders/echoes each
        // lane exactly as it would on the pure routes.
        if (body.route === "MIXED") {
          if (body.connect?.breakdown) {
            setFundingPreview({
              breakdown: body.connect.breakdown,
              totalDebitCents: body.connect.totalDebitCents ?? 0,
              fundableCount: body.connect.fundableCount,
              planDigest: body.connect.planDigest,
            });
          }
          if (body.wise) {
            setWiseSplit({
              wiseEligibleTotalCents: body.wise.wiseEligibleTotalCents,
              eligibleCount: body.wise.eligibleCount ?? 0,
              ineligibleCount: body.wise.ineligibleCount ?? 0,
              digest: body.wise.digest,
              balanceState: body.wise.balanceState,
              availableBalanceCents: body.wise.availableBalanceCents,
            });
          }
        }
        // A fresh preview supersedes any prior 409-drift banner.
        setDriftMessage(null);
      } catch {
        if (!cancelled) setPreviewError(true);
      } finally {
        if (!cancelled) setFundingPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [confirmCloseCycle, previewNonce]);

  // Codex F7 → owner ruling 2026-07-23: rail + auto payout are set ONLY per
  // creator now (no brand-level default), and the LIST view has no per-cycle
  // preview yet — there is no single brand-wide signal left to guess from
  // (a cycle could have any mix of per-creator settings). So the list-level
  // label always stays the fail-safe "Close Cycle" placeholder; the modal's
  // SERVER-RESOLVED route (fetched the moment it opens) is the only
  // authoritative "Close and Pay Cycle" signal — see resolveCloseCycleState
  // in CloseCycleConfirmModal, which the page feeds the resolved facts.
  const listWillAutoPay = false;

  const [newCampaignId, setNewCampaignId] = useState("");
  const [newFrequency, setNewFrequency] =
    useState<PayCycleCreateFrequency>("MONTHLY");
  const [newStart, setNewStart] = useState("");
  const [newEnd, setNewEnd] = useState("");
  const [isCreating, setIsCreating] = useState(false);

  // Payment settings state (moved from /brand/campaign)
  const [paymentSettings, setPaymentSettings] = useState<PaymentSettings>({
    paymentPerVideo: null,
    basePayMinViews: 0,
    viewBonuses: [],
    // Default must match the schema/live DB default (REPLACE). Defaulting to
    // "ADD" here means a failed GET /api/brand/campaign leaves the editable
    // form seeded with the wrong mode; saving any unrelated field would then
    // flip the campaign REPLACE->ADD for all creators and inflate payouts.
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: [],
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
    payCycleFrequency: "NONE",
    payCycleAnchorDay: null,
    payCycleAnchorWeekday: null,
    payCycleAnchorDays: [],
    // Defaults must match the schema/live DB defaults — a failed GET must
    // never seed a form that flips these on an unrelated save.
    viewAggregationMode: "HIGHEST",
    viewFreezeDays: null,
    retainerEnabled: false,
    retainerAmount: null,
    flatRateEnabled: false,
    flatRateAmount: null,
    // Pay stack 3: null = inherit the platform default until the GET below loads.
    cyclePayoutMode: null,
    maturityWindowDays: null,
  });
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  // Bonus lanes: view bonuses / CPM are independently toggleable (owner
  // 2026-07-22 — mix and match). Seeded from the loaded settings; a lane
  // toggled OFF clears its inputs on save.
  const [bonusType, setBonusType] = useState<BonusType>("NONE");
  const [showAddPaymentModal, setShowAddPaymentModal] = useState(false);

  // ── Fetchers ────────────────────────────────────────────────────────────

  const fetchPayments = useCallback(async () => {
    setPaymentsLoading(true);
    try {
      const res = await fetch("/api/brand/payments");
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json = await safeJson<PaymentsResponse>(res);
      if (json === null) throw new Error("Payments API returned an empty/invalid body");
      setPayments(json.payments);
      setSummary(json.summary);
      setPaymentsError("");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to load payments";
      setPaymentsError(message);
    } finally {
      setPaymentsLoading(false);
    }
  }, []);

  // Maturity-window top-ups from the dedicated list route. A best-effort merge
  // into the same table — a failure here leaves the empty list (and never blocks
  // the primary payments list or surfaces a blocking error).
  const fetchMaturityPayments = useCallback(async () => {
    try {
      const res = await fetch("/api/brand/maturity-payments");
      if (!res.ok) {
        setMaturityPayments([]);
        return;
      }
      const json = await safeJson<MaturityPaymentsResponse>(res);
      setMaturityPayments(json?.maturityPayments ?? []);
    } catch {
      setMaturityPayments([]);
    }
  }, []);

  const fetchPayCycles = useCallback(() => {
    const version = ++cycleReadVersion.current;
    // Keep existing cards mounted during refresh so a queued retry stays acknowledged.
    return fetch("/api/brand/pay-cycles")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((rows: PayCycleData[]) => {
        if (version !== cycleReadVersion.current) return false;
        setPayCycles(rows.map((row) => {
          if (!committedCloses.current.has(row.id)) return row;
          return row.status === "OPEN" || row.status === "HELD"
            ? { ...row, status: "CLOSED", dispatchPending: committedCloses.current.get(row.id), canRetryWiseBatch: false }
            : row;
        }));
        return true;
      })
      .catch(() => { toast.error("Failed to load pay cycles"); return false; })
      .finally(() => setCyclesLoading(false));
  }, [toast]);

  const fetchCampaigns = useCallback(() => {
    fetch("/api/brand/campaigns")
      .then((r) => (r.ok ? r.json() : []))
      .then((data: CampaignOption[]) => setCampaigns(data))
      .catch(() => {});
  }, []);

  const fetchPaymentSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const res = await fetch("/api/brand/campaign");
      if (!res.ok) throw new Error("Failed to load payment settings");
      const data = await res.json();
      const loadedBonuses = Array.isArray(data.viewBonuses)
        ? data.viewBonuses
        : [];
      const loadedCpmTiers = Array.isArray(data.cpmTiers) ? data.cpmTiers : [];
      const loadedCpmRate = data.cpmRate ?? null;
      setPaymentSettings({
        paymentPerVideo: data.paymentPerVideo ?? null,
        basePayMinViews: data.basePayMinViews ?? 0,
        viewBonuses: loadedBonuses,
        // Fall back to the schema/live DB default (REPLACE), never "ADD", so a
        // response missing viewBonusMode cannot silently inflate creator pay.
        viewBonusMode: (data.viewBonusMode ?? "REPLACE") as ViewBonusMode,
        cpmRate: loadedCpmRate,
        cpmViewUnit: data.cpmViewUnit ?? 1000,
        cpmCapViews: data.cpmCapViews ?? null,
        cpmTiers: loadedCpmTiers,
        // Default must match the schema default (ADD = today's behavior).
        cpmMode: (data.cpmMode ?? "ADD") as CpmMode,
        cpmMinViews: data.cpmMinViews ?? null,
        // Default must match the schema default (PER_VIDEO = today's behavior).
        tierEvaluationMode: (data.tierEvaluationMode ??
          "PER_VIDEO") as TierEvaluationMode,
        payCycleFrequency: (data.payCycleFrequency ?? "NONE") as PayCycleFrequency,
        payCycleAnchorDay: data.payCycleAnchorDay ?? null,
        payCycleAnchorWeekday: data.payCycleAnchorWeekday ?? null,
        payCycleAnchorDays: Array.isArray(data.payCycleAnchorDays)
          ? [...data.payCycleAnchorDays].sort((a: number, b: number) => a - b)
          : [],
        // Stack 2 counting rules + retainer. Defaults mirror the schema
        // defaults (HIGHEST / inherit / off) so a sparse payload can't flip
        // them on the next save.
        viewAggregationMode:
          data.viewAggregationMode === "COMBINED" ? "COMBINED" : "HIGHEST",
        viewFreezeDays:
          typeof data.viewFreezeDays === "number" ? data.viewFreezeDays : null,
        retainerEnabled: data.retainerEnabled === true,
        retainerAmount:
          data.retainerAmount == null ? null : Number(data.retainerAmount),
        flatRateEnabled: data.flatRateEnabled === true,
        flatRateAmount:
          data.flatRateAmount == null ? null : Number(data.flatRateAmount),
        // Pay stack 3: null (no per-campaign override) inherits the platform
        // default — never guess a non-null value here.
        cyclePayoutMode:
          data.cyclePayoutMode === "MATURITY_WINDOW" ||
          data.cyclePayoutMode === "CYCLE_ONLY"
            ? (data.cyclePayoutMode as CyclePayoutMode)
            : null,
        maturityWindowDays:
          typeof data.maturityWindowDays === "number"
            ? data.maturityWindowDays
            : null,
      });
      // Seed the bonus-type choice from what's actually active.
      const bonusesActive = loadedBonuses.length > 0;
      const cpmActive =
        (loadedCpmRate !== null && loadedCpmRate > 0) ||
        loadedCpmTiers.length > 0;
      setBonusType(
        bonusesActive && cpmActive
          ? "BOTH"
          : bonusesActive
            ? "VIEW_BONUSES"
            : cpmActive
              ? "CPM"
              : "NONE",
      );
    } catch {
      toast.error("Failed to load payment settings");
    } finally {
      setSettingsLoading(false);
    }
  }, [toast]);

  // Load all in parallel on mount
  useEffect(() => {
    fetchPayments();
    fetchMaturityPayments();
    fetchCampaigns();
    fetchPaymentSettings();
  }, [fetchPayments, fetchMaturityPayments, fetchCampaigns, fetchPaymentSettings]);

  useEffect(() => {
    fetchPayCycles();
  }, [fetchPayCycles]);

  useEffect(() => {
    if (cycleFilter && !payCycles.some((cycle) => cycle.id === cycleFilter)) {
      setCycleFilter("");
    }
    if (expandedId && !payCycles.some((cycle) => cycle.id === expandedId)) {
      setExpandedId(null);
    }
  }, [cycleFilter, expandedId, payCycles]);

  // ── Payment settings handlers ───────────────────────────────────────────

  const updateSettingsField = <K extends keyof PaymentSettings>(
    key: K,
    value: PaymentSettings[K],
  ) => {
    setPaymentSettings((prev) => ({ ...prev, [key]: value }));
  };

  const addBonusRow = () => {
    setPaymentSettings((prev) => ({
      ...prev,
      viewBonuses: [...prev.viewBonuses, { views: 0, bonus: 0 }],
    }));
  };

  const updateBonus = (
    index: number,
    field: keyof ViewBonus,
    value: number,
  ) => {
    setPaymentSettings((prev) => ({
      ...prev,
      viewBonuses: prev.viewBonuses.map((vb, i) =>
        i === index ? { ...vb, [field]: value } : vb,
      ),
    }));
  };

  const removeBonus = (index: number) => {
    setPaymentSettings((prev) => ({
      ...prev,
      viewBonuses: prev.viewBonuses.filter((_, i) => i !== index),
    }));
  };

  // (removed: addCpmTierRow / updateCpmTier / removeCpmTier — the CPM tier
  // rows they backed now live in the shared PayStructureForm's Advanced CPM
  // disclosure, which owns its own draft rows.)

  // The shared PayStructureForm owns EVERY pay-lane draft (base pay, both
  // bonus lanes, the full CPM lane incl. tier rows / cpmMode /
  // tierEvaluationMode, view-counting rules, retainer); its submit is stashed
  // here so the page's external "Save Payment Settings" button — which also
  // owns the pay-cycle cadence + maturity-window controls — can drive it.
  const payFormSubmitRef = useRef<(() => void) | null>(null);
  // Bumped after a successful save to remount the pay form against the
  // freshly-refetched settings (see handlePayFormSubmit).
  const [payFormSeed, setPayFormSeed] = useState(0);

  // Receives the shared form's PATCH body and merges in the program/cycle
  // fields the form does not edit (pay-cycle cadence + anchors, maturity
  // window) so EVERY field the old hand-rolled editor saved is still saved.
  //
  // The shared form is now AUTHORITATIVE for every pay field — base pay, both
  // bonus lanes, viewBonusMode, the full CPM lane INCLUDING cpmMode /
  // tierEvaluationMode / the tier ROWS (its Advanced disclosure), the
  // view-counting rules and the retainer. Nothing pay-related is merged from
  // `paymentSettings` any more.
  //
  // That is deliberate and load-bearing: this used to infer the CPM lane's
  // state from KEY ABSENCE (`!("cpmTiers" in payBody)`) and merge tiers back
  // in from `paymentSettings`, which was fetched once at mount. Toggling CPM
  // off, saving (tiers correctly cleared to [] server-side), then toggling it
  // back on and saving RESURRECTED the deleted tiers — plus cpmCapViews and
  // cpmMinViews — from that stale snapshot. Lane state now travels explicitly
  // in the body the form builds, and a successful save re-seeds the form from
  // the server (see below), so the merge has no stale source left to read.
  const handlePayFormSubmit = async (payBody: Record<string, unknown>) => {
    setSavingSettings(true);
    try {
      const body: Record<string, unknown> = {
        // Pay-cycle cadence + anchors (untouched — still their own controls).
        payCycleFrequency: paymentSettings.payCycleFrequency,
        payCycleAnchorDay:
          paymentSettings.payCycleFrequency === "MONTHLY"
            ? (paymentSettings.payCycleAnchorDay ?? 1)
            : paymentSettings.payCycleAnchorDay,
        payCycleAnchorWeekday:
          paymentSettings.payCycleFrequency === "WEEKLY" ||
          paymentSettings.payCycleFrequency === "BIWEEKLY"
            ? (paymentSettings.payCycleAnchorWeekday ?? 1)
            : paymentSettings.payCycleAnchorWeekday,
        payCycleAnchorDays:
          paymentSettings.payCycleFrequency === "DAYS_OF_MONTH"
            ? paymentSettings.payCycleAnchorDays
            : undefined,
        // Pay stack 3: maturity window (untouched — still its own control).
        cyclePayoutMode: paymentSettings.cyclePayoutMode,
        maturityWindowDays:
          paymentSettings.cyclePayoutMode === "MATURITY_WINDOW"
            ? (paymentSettings.maturityWindowDays ?? null)
            : null,
        ...payBody,
      };
      const res = await fetch("/api/brand/campaign", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      toast.success("Payment settings saved");
      // The save may have changed payCycleFrequency on the program campaign;
      // refresh the campaigns list so the New Pay Cycle modal's auto-cycle
      // helper reflects the new cadence in the same session.
      fetchCampaigns();
      // Re-read the persisted settings and REMOUNT the pay form from them.
      // The form snapshots `initial` on mount and owns its drafts after that,
      // so without this a lane cleared by the save (CPM off ⇒ cpmTiers []) is
      // still sitting in the form's draft state: toggling the lane back on
      // would show — and re-save — rows the server no longer has. Re-seeding
      // from the server is what makes the form's view of the lane and the DB
      // agree within a session.
      await fetchPaymentSettings();
      setPayFormSeed((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSavingSettings(false);
    }
  };

  const savePaymentSettings = () => {
    // "Specific days" needs at least one pay day before saving.
    if (
      paymentSettings.payCycleFrequency === "DAYS_OF_MONTH" &&
      paymentSettings.payCycleAnchorDays.length === 0
    ) {
      toast.error("Pick at least one pay day of the month");
      return;
    }
    // Drive the shared form — it validates its drafts and then calls
    // handlePayFormSubmit (a silent no-op if the drafts are invalid or a save
    // is already in flight, matching the form's own guard).
    payFormSubmitRef.current?.();
  };

  // ── Payment actions ─────────────────────────────────────────────────────

  const handleApprove = async (paymentId: string) => {
    setActionLoadingId(paymentId);
    try {
      const res = await fetch(`/api/brand/payments/${paymentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "APPROVED" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      await fetchPayments();
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to approve payment";
      setPaymentsError(message);
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleMarkSent = async (paymentId: string) => {
    setActionLoadingId(paymentId);
    try {
      const res = await fetch(`/api/brand/payments/${paymentId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "SENT" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      await fetchPayments();
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to update payment";
      setPaymentsError(message);
    } finally {
      setActionLoadingId(null);
    }
  };

  // ── Pay cycle actions ───────────────────────────────────────────────────

  // Preset cadences PREFILL the end date from the start date (still
  // editable, exactly as before). Custom never prefills: the brand picks
  // both dates explicitly.
  const handleNewFrequencyChange = (value: PayCycleCreateFrequency) => {
    setNewFrequency(value);
    if (isPresetFrequency(value) && newStart) {
      const end = presetCycleEndYmd(newStart, value);
      if (end) setNewEnd(end);
    } else if (!isPresetFrequency(value)) {
      // Custom never prefills: clear any cadence-derived end date left over
      // from a preset so the brand always picks the end explicitly.
      setNewEnd("");
    }
  };

  const handleNewStartChange = (value: string) => {
    setNewStart(value);
    if (isPresetFrequency(newFrequency) && value) {
      const end = presetCycleEndYmd(value, newFrequency);
      if (end) setNewEnd(end);
    }
  };

  const handleCreateCycle = async () => {
    if (!newCampaignId || !newStart || !newEnd) {
      toast.error("Fill in all fields");
      return;
    }
    // yyyy-MM-dd strings compare correctly lexicographically.
    if (newEnd <= newStart) {
      toast.error("End date must be after the start date");
      return;
    }
    if (
      newFrequency === "CUSTOM" &&
      customCycleTooLong(new Date(newStart), new Date(newEnd))
    ) {
      toast.error(
        `Custom cycles can span at most ${CUSTOM_CYCLE_MAX_DAYS} days`,
      );
      return;
    }
    setIsCreating(true);
    try {
      const res = await fetch("/api/brand/pay-cycles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          campaignId: newCampaignId,
          frequency: newFrequency,
          periodStart: newStart,
          periodEnd: newEnd,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        toast.error(data.error ?? "Failed to create pay cycle");
        return;
      }
      toast.success("Pay cycle created");
      setShowCreateModal(false);
      setNewCampaignId("");
      setNewStart("");
      setNewEnd("");
      fetchPayCycles();
    } catch {
      toast.error("Failed to create pay cycle");
    } finally {
      setIsCreating(false);
    }
  };

  // Codex G14: closing carries the LAST previewed route + debit as an echo. The server
  // re-resolves and 409s on drift (ROUTE_DRIFT / DEBIT_DRIFT / PREVIEW_REQUIRED); on a
  // 409 we re-fetch the preview (bump the nonce), keep the modal open, and require a
  // fresh confirm against the new numbers. Returns true only on a real close.
  const handleCloseCycle = async (
    id: string,
    expected: {
      expectedRoute: ResolvedPayoutRoute | null;
      expectedTotalDebitCents: number | undefined;
      expectedWiseSetDigest?: string;
      expectedConnectPlanDigest?: string;
      expectedWiseTotalCents?: number;
    },
  ): Promise<boolean> => {
    setClosingId(id);
    try {
      const res = await fetch(`/api/brand/pay-cycles/${id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRoute: expected.expectedRoute ?? undefined,
          expectedTotalDebitCents: expected.expectedTotalDebitCents,
          // K-3 (F-I2): echo the WISE-eligible SET digest so the close binds the exact set.
          expectedWiseSetDigest: expected.expectedWiseSetDigest,
          // Phase D (G11): echo the CONNECT immutable-plan digest (exact plan bind).
          expectedConnectPlanDigest: expected.expectedConnectPlanDigest,
          // Per-creator rails (MIXED): the Wise-lane total, bound exactly.
          expectedWiseTotalCents: expected.expectedWiseTotalCents,
        }),
      });
      if (res.status === 409) {
        const data = await res.json().catch(() => ({}));
        const code = (data as { code?: string }).code;
        const drift =
          code === "DEBIT_DRIFT"
            ? "The amount to debit changed — review the updated total and confirm again."
            : code === "ROUTE_DRIFT"
              ? "How this cycle pays out changed — review and confirm again."
              : "The cycle changed since preview — review the updated totals and confirm again.";
        toast.error(drift);
        // §4.1 "409 drift": show the re-preview copy in the modal and DISABLE the CTA until
        // the re-fetched preview lands, then re-fetch for the SAME cycle (modal stays open).
        setDriftMessage(drift);
        setPreviewNonce((n) => n + 1);
        return false;
      }
      if (!res.ok) {
        const data = await res.json();
        toast.error(data.error ?? "Failed to close pay cycle");
        return false;
      }
      const body = await res.json();
      if (body?.closed !== true) {
        toast.error("Could not confirm the cycle status. Refresh before trying again.");
        fetchPayCycles();
        return false;
      }
      const pending = body.dispatchPending === true;
      committedCloses.current.set(id, pending);
      cycleReadVersion.current += 1;
      setPayCycles((rows) => rows.map((row) => row.id === id ? { ...row, status: "CLOSED", dispatchPending: pending, canRetryWiseBatch: false } : row));
      if (pending) toast.info("Pay cycle closed. Payout dispatch is pending; automatic recovery will retry.");
      else toast.success("Pay cycle closed. Check each creator’s payout status for payment confirmation.");
      fetchPayCycles();
      return true;
    } catch {
      toast.error("Failed to close pay cycle");
      return false;
    } finally {
      setClosingId(null);
    }
  };

  // Brand explicitly confirms closing + paying out the cycle (no silent
  // auto-pay): the confirm dialog shows the total before the ACH debit + the
  // Stripe Connect transfers fire. Only closes the modal on a successful close —
  // a 409 drift keeps it open with refreshed numbers (Codex G14).
  const confirmCloseAndPay = async () => {
    const cycle = confirmCloseCycle;
    if (!cycle) return;
    // The SYNCHRONOUS double-click re-entrancy guard now lives in CloseCycleConfirmModal
    // (its own inFlightRef around the confirm button), so a duplicate click never reaches
    // here. This handler just performs the close and closes the modal on success — a 409
    // drift keeps it open with refreshed numbers (Codex G14).
    const ok = await handleCloseCycle(cycle.id, {
      expectedRoute: resolvedRoute,
      // Fix-round I (I-2): echo the amount for THIS route. CONNECT/MIXED bind the ACH
      // debit (fundingPreview.totalDebitCents); WISE_BATCH binds the Wise-eligible total
      // (wiseSplit.wiseEligibleTotalCents) — previously the Connect-only field was sent for
      // Wise too (undefined), so the close could not amount-bind a Wise batch and a creator
      // switching to Wise before close inflated it silently. LEGACY_MANUAL auto-pays nobody.
      expectedTotalDebitCents:
        resolvedRoute === "WISE_BATCH"
          ? wiseSplit?.wiseEligibleTotalCents
          : fundingPreview?.totalDebitCents,
      // K-3 (F-I2): the Wise rail binds the SET digest (pure WISE_BATCH and the
      // Wise lane of a MIXED close); CONNECT/LEGACY_MANUAL omit it.
      expectedWiseSetDigest:
        resolvedRoute === "WISE_BATCH" || resolvedRoute === "MIXED"
          ? wiseSplit?.digest
          : undefined,
      // Phase D (G11): the Connect rail binds the immutable-plan digest (pure
      // CONNECT and the Connect lane of a MIXED close).
      expectedConnectPlanDigest:
        resolvedRoute === "CONNECT" || resolvedRoute === "MIXED"
          ? fundingPreview?.planDigest
          : undefined,
      // Per-creator rails (MIXED): the Wise-lane total is bound separately from
      // the Connect debit (exact cents, no tolerance).
      expectedWiseTotalCents:
        resolvedRoute === "MIXED"
          ? wiseSplit?.wiseEligibleTotalCents
          : undefined,
    });
    if (ok) setConfirmCloseCycle(null);
  };

  const handleExport = (payCycleId: string) => {
    window.open(`/api/brand/export?type=pay-cycle&id=${payCycleId}`, "_blank");
  };

  // "Snapshot views now" — freeze the counted views for this cycle with a
  // timestamp so a creator's later view gains can't dispute what was paid.
  const [snapshottingId, setSnapshottingId] = useState<string | null>(null);
  // Per-cycle "count views through this moment" opt-in (payday capture). Checked
  // by default on payday; undefined = the default. Missing/false → legacy
  // window-fixed snapshot.
  const [captureThrough, setCaptureThrough] = useState<Record<string, boolean>>(
    {},
  );
  // Whether a snapshot of THIS cycle should count through the capture moment:
  // only on/after payday, only OPEN, and only when the (default-checked) option
  // is checked.
  const wantsCaptureThrough = (cycle: PayCycleData): boolean =>
    cycle.status === "OPEN" &&
    isPayCyclePayday(cycle) &&
    (captureThrough[cycle.id] ?? true);

  const handleSnapshotViews = async (
    payCycleId: string,
    includeThroughCapture = false,
  ) => {
    setSnapshottingId(payCycleId);
    try {
      const res = await fetch(
        `/api/brand/pay-cycles/${payCycleId}/snapshot`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ includeThroughCapture }),
        },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Failed to snapshot views");
        return;
      }
      toast.success(
        includeThroughCapture
          ? "Views snapshotted through now: today's posts are counted"
          : "Views snapshotted, timestamped for your records",
      );
      fetchPayCycles();
    } catch {
      toast.error("Failed to snapshot views");
    } finally {
      setSnapshottingId(null);
    }
  };

  // Click-time guard in front of "Snapshot views now": if the trap holds,
  // hold the POST and ask which cycle the brand meant instead.
  const handleSnapshotClick = (cycle: PayCycleData) => {
    const suggested = findWrongCycleSuggestion(cycle, payCycles);
    if (suggested) {
      setWrongCycleWarning({ action: "snapshot", target: cycle, suggested });
      return;
    }
    handleSnapshotViews(cycle.id, wantsCaptureThrough(cycle));
  };

  // Click-time guard in front of "Close Pay Cycle & Pay": if the trap holds,
  // show the warning BEFORE the existing close-confirm modal.
  const handleCloseCycleClick = (cycle: PayCycleData) => {
    const suggested = findWrongCycleSuggestion(cycle, payCycles);
    if (suggested) {
      setWrongCycleWarning({ action: "close", target: cycle, suggested });
      return;
    }
    setConfirmCloseCycle(cycle);
  };

  // Warning primary action — "Snapshot/Close {O} instead": swap the acted-on
  // cycle to the suggested one.
  const handleWrongCyclePrimary = () => {
    if (!wrongCycleWarning) return;
    const { action, suggested } = wrongCycleWarning;
    setWrongCycleWarning(null);
    if (action === "snapshot") {
      handleSnapshotViews(suggested.id, wantsCaptureThrough(suggested));
    } else {
      setConfirmCloseCycle(suggested);
    }
  };

  // Warning secondary action — "Continue with this cycle": proceed with the
  // originally-clicked target, unchanged.
  const handleWrongCycleSecondary = () => {
    if (!wrongCycleWarning) return;
    const { action, target } = wrongCycleWarning;
    setWrongCycleWarning(null);
    if (action === "snapshot") {
      handleSnapshotViews(target.id, wantsCaptureThrough(target));
    } else {
      setConfirmCloseCycle(target);
    }
  };

  // Pay stack 3 — brand confirms (or retries) a cycle payout maturity window
  // top-up. Only reachable when `cycle.maturitySettlement.status` is READY
  // (the nightly sweep found a positive delta) or HELD (a prior confirm found
  // insufficient escrow). POSTs the same route either way — settleCycleMaturity
  // re-evaluates the gate itself, so a retry after funding just works.
  const [settlingId, setSettlingId] = useState<string | null>(null);

  const handleSettleMaturity = async (cycle: PayCycleData) => {
    setSettlingId(cycle.id);
    try {
      const res = await fetch(
        `/api/brand/pay-cycles/${cycle.id}/maturity-settle`,
        { method: "POST" },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? "Failed to settle maturity top-up");
        return;
      }
      if (data.held) {
        toast.error(
          "Not enough escrow to cover the top-up yet: fund your balance and retry.",
        );
      } else if (data.totalDeltaCents > 0) {
        // "Confirmed / queued", never "paid": this wave mints PENDING rows, and
        // dispatching them to the creator is a separate action. Saying "settled"
        // here told the brand money had moved when none had.
        toast.success(
          data.status === "PARTIAL"
            ? `Top-up confirmed: ${fmtMoneyShort(data.totalDeltaCents / 100)} queued for payout (window still open, more may follow)`
            : `Maturity top-up confirmed: ${fmtMoneyShort(data.totalDeltaCents / 100)} queued for payout`,
        );
      } else if (data.failedCents > 0) {
        // A zero delta with failed rows is NOT "nothing owed" — the failures were
        // reversed and re-entered the baseline, so the creators are still owed.
        toast.error(
          `Maturity window closed, but ${fmtMoneyShort(data.failedCents / 100)} of top-ups failed to pay out: creators are still owed it. Retry those payouts.`,
        );
      } else {
        toast.success("Maturity window closed, nothing additional owed");
      }
      fetchPayCycles();
    } catch {
      toast.error("Failed to settle maturity top-up");
    } finally {
      setSettlingId(null);
    }
  };

  // ── Loading state (both tabs loading on first mount) ────────────────────

  if (paymentsLoading && cyclesLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // ── Derived stat strip values ───────────────────────────────────────────

  const openCyclesCount = payCycles.filter((c) => c.status === "OPEN").length;
  // "Total owed" = sum of unsettled obligations across every non-PAID cycle.
  // The API's per-cycle `totalOwed` already excludes creators whose payout has
  // SENT/CONFIRMED, so this is the money the brand still has to pay out.
  const totalOwed = payCycles
    .filter((c) => c.status !== "PAID")
    .reduce((sum, c) => sum + (c.totalOwed ?? 0), 0);
  const stats = [
    {
      label: "Total Owed",
      value: formatCurrency(totalOwed),
      icon: Banknote,
      color: totalOwed > 0 ? "text-[var(--color-warning)]" : "text-themed-dim",
    },
    {
      label: "Total Paid",
      value: formatCurrency(summary.totalPaid),
      icon: DollarSign,
      // A $0 total is not a success; colour is earned by a non-zero figure.
      color: summary.totalPaid > 0 ? "text-[var(--color-success)]" : "text-themed-dim",
    },
    {
      label: "Total Pending",
      value: formatCurrency(summary.totalPending),
      icon: Clock,
      color: summary.totalPending > 0 ? "text-[var(--color-warning)]" : "text-themed-dim",
    },
    {
      label: "Open Cycles",
      value: openCyclesCount.toString(),
      icon: Calendar,
      // An open-cycle COUNT is neither an action nor a state (§6).
      color: "text-themed-dim",
    },
  ];

  // New Pay Cycle modal: the auto-cycles helper only applies to the brand's
  // program campaign — creator copies inherit payCycleFrequency for display
  // but never mint automatic cycles.
  const newCycleCampaign = campaigns.find((c) => c.id === newCampaignId);
  const showAutoCycleHelper =
    newCycleCampaign?.isProgramCampaign === true &&
    newCycleCampaign.payCycleFrequency != null;
  const displayedPayCycles = cycleFilter
    ? payCycles.filter((cycle) => cycle.id === cycleFilter)
    : payCycles;

  // Union of per-Payment rows and maturity-window top-up rows, newest first, for
  // the "All Payments" table. Tagged by rowKind so per-kind actions (Approve /
  // Mark Sent are Payment-only; Pay Now routes to the matching payout rail).
  const allPaymentRows: AllPaymentRow[] = [
    ...payments.map((p) => ({ rowKind: "PAYMENT" as const, ...p })),
    ...maturityPayments.map((m) => ({
      rowKind: "MATURITY_PAYMENT" as const,
      ...m,
    })),
  ].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-heading-3 text-themed">
            Creator{" "}
            <span className="text-themed-muted">
              payments
            </span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Manage pay cycles and creator payouts.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeTab === "cycles" && (
            <Button size="sm" onClick={() => setShowCreateModal(true)}>
              <Plus className="w-4 h-4 mr-2" />
              New Pay Cycle
            </Button>
          )}
          {activeTab === "payments" && (
            <Button size="sm" onClick={() => setShowAddPaymentModal(true)}>
              <Plus className="w-4 h-4 mr-2" />
              Add Payment
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="border border-themed"
            onClick={() => {
              if (activeTab === "cycles") fetchPayCycles();
              else {
                fetchPayments();
                fetchMaturityPayments();
              }
            }}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Funding source — respects the brand's chosen rail: WISE brands see the
          Wise/PayPal integrations card; STRIPE_CONNECT brands see the ACH bank card
          (or the legacy card when the Connect flag is off) WITH the Wise/PayPal
          card beneath it. The id is the scroll target for deep-links that send a
          brand here to connect Wise (e.g. PayNowModal's "Connect Wise" CTA). */}
      <div id="brand-funding-source">
        <BrandFundingSection
          onFundingChanged={refreshConnectAutoPay}
          payoutMethod={payoutMethod}
          showStripeConnect={stripeConnectRevealed}
          onManageStripe={revealStripeConnect}
        />
      </div>

      {/* Payout method card REMOVED (owner, 2026-07-22), and the roster's
          "Default payout method" row REMOVED (owner ruling, 2026-07-23) — rail
          + auto payout are set ONLY per creator now, in the creator payouts
          table (PaymentsCreatorRoster). Prerequisite warnings render inline per
          creator + in the close-confirm modal's split summary. The
          PayoutMethodSelector component is retained (unit-tested) but no
          longer rendered anywhere. */}

      {/* Inline payment error banner */}
      {paymentsError && payments.length > 0 && (
        <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-4 py-3 text-sm text-[var(--color-danger)]">
          {paymentsError}
        </div>
      )}

      {/* Compact Stat Strip */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-3.5 w-3.5 shrink-0 ${stat.color}`} aria-hidden />
                <div className="min-w-0">
                  <p className="text-micro truncate uppercase text-themed-muted">
                    {stat.label}
                  </p>
                  <p className="nums text-body-sm text-themed">{stat.value}</p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Payment Settings (Pay Cycle + Payment Structure) */}
      {!settingsLoading && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Pay Cycle */}
            <GlassCard className="p-4">
              <div className="flex items-center gap-2 mb-4 pb-3 border-b border-themed">
                <MeaningIcon meaning="schedule" icon={Calendar} className="h-4 w-4" />
                <h2 className="text-body-sm text-themed">Pay Cycle</h2>
              </div>
              <div className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-themed-muted mb-1.5">
                    Frequency
                  </label>
                  <select
                    value={paymentSettings.payCycleFrequency}
                    onChange={(e) =>
                      updateSettingsField(
                        "payCycleFrequency",
                        e.target.value as PayCycleFrequency,
                      )
                    }
                    className="glass-input w-full h-9 px-3 py-1 text-sm rounded-control"
                  >
                    <option value="NONE">None</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="BIWEEKLY">Bi-weekly</option>
                    <option value="MONTHLY">Monthly</option>
                    <option value="DAYS_OF_MONTH">Specific days</option>
                  </select>
                </div>
                {paymentSettings.payCycleFrequency === "DAYS_OF_MONTH" && (
                  <DaysOfMonthPicker
                    value={paymentSettings.payCycleAnchorDays}
                    onChange={(days) =>
                      updateSettingsField("payCycleAnchorDays", days)
                    }
                    dense
                  />
                )}
                {paymentSettings.payCycleFrequency === "MONTHLY" && (
                  <div>
                    <label className="block text-sm font-medium text-themed-muted mb-1.5">
                      Cycle starts on
                    </label>
                    <select
                      value={paymentSettings.payCycleAnchorDay ?? 1}
                      onChange={(e) =>
                        updateSettingsField(
                          "payCycleAnchorDay",
                          parseInt(e.target.value, 10),
                        )
                      }
                      className="glass-input w-full h-9 px-3 py-1 text-sm rounded-control"
                      aria-label="Monthly cycle start day"
                    >
                      {Array.from({ length: 28 }, (_, i) => i + 1).map(
                        (day) => (
                          <option key={day} value={day}>
                            The {ordinalDay(day)} of each month
                          </option>
                        ),
                      )}
                    </select>
                    <p className="mt-1.5 text-xs text-themed-dim">
                      Each cycle starts on this day and ends the day before
                      the next one begins. Changing it only affects future
                      cycles.
                    </p>
                  </div>
                )}
                {(paymentSettings.payCycleFrequency === "WEEKLY" ||
                  paymentSettings.payCycleFrequency === "BIWEEKLY") && (
                  <div>
                    <label className="block text-sm font-medium text-themed-muted mb-1.5">
                      Cycle starts on
                    </label>
                    <select
                      value={paymentSettings.payCycleAnchorWeekday ?? 1}
                      onChange={(e) =>
                        updateSettingsField(
                          "payCycleAnchorWeekday",
                          parseInt(e.target.value, 10),
                        )
                      }
                      className="glass-input w-full h-9 px-3 py-1 text-sm rounded-control"
                      aria-label="Weekly cycle start day"
                    >
                      {WEEKDAY_ORDER.map((weekday) => (
                        <option key={weekday} value={weekday}>
                          {WEEKDAY_LABELS[weekday]}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1.5 text-xs text-themed-dim">
                      Cycles start on this weekday and run{" "}
                      {paymentSettings.payCycleFrequency === "BIWEEKLY"
                        ? "two weeks"
                        : "one week"}
                      . Changing it only affects future cycles.
                    </p>
                  </div>
                )}
                <p className="text-xs text-themed-dim">
                  Pay cycles are created automatically on this schedule and
                  aggregate each creator&apos;s earnings into periodic payouts.
                  Closing a cycle and paying out stays in your hands.
                </p>
              </div>
            </GlassCard>

            {/* Payment Structure */}
            <GlassCard className="p-4">
              <div className="flex items-center gap-2 mb-4 pb-3 border-b border-themed">
                <MeaningIcon meaning="money" icon={DollarSign} className="h-4 w-4" />
                <h2 className="text-body-sm text-themed">
                  Payment Structure
                </h2>
              </div>
              <div className="space-y-3">
                <div className="flex items-start gap-2 text-xs text-themed-dim">
                  <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <p>
                    New rates apply only to videos posted from this point
                    forward. Existing videos keep their original rate.
                  </p>
                </div>
                <PayStructureForm
                  // Remounts after a successful save so the drafts re-seed
                  // from the refetched settings (stale-lane fix, see
                  // handlePayFormSubmit).
                  key={payFormSeed}
                  initial={{
                    paymentPerVideo: paymentSettings.paymentPerVideo,
                    basePayMinViews: paymentSettings.basePayMinViews,
                    viewBonuses: paymentSettings.viewBonuses,
                    viewBonusMode: paymentSettings.viewBonusMode,
                    cpmRate: paymentSettings.cpmRate,
                    cpmViewUnit: paymentSettings.cpmViewUnit,
                    cpmCapViews: paymentSettings.cpmCapViews,
                    cpmMinViews: paymentSettings.cpmMinViews,
                    cpmTiers: paymentSettings.cpmTiers,
                    cpmMode: paymentSettings.cpmMode,
                    tierEvaluationMode: paymentSettings.tierEvaluationMode,
                    viewAggregationMode: paymentSettings.viewAggregationMode,
                    viewFreezeDays: paymentSettings.viewFreezeDays,
                    retainerEnabled: paymentSettings.retainerEnabled,
                    retainerAmount: paymentSettings.retainerAmount,
                    flatRateEnabled: paymentSettings.flatRateEnabled,
                    flatRateAmount: paymentSettings.flatRateAmount,
                  }}
                  saving={savingSettings}
                  onSubmit={handlePayFormSubmit}
                  renderActions={({ submit }) => {
                    // Stash the form's submit so the page's external
                    // "Save Payment Settings" button can drive it; the form
                    // renders no action row of its own here.
                    payFormSubmitRef.current = submit;
                    return null;
                  }}
                />

                {/* Cycle Payout Maturity Window — kept as its own control
                    (pay-cycle frequency/anchors + maturity window are
                    untouched by the shared-component swap). */}
                <div className="border-t border-themed pt-4">
                  <label className="block text-sm font-medium text-themed-muted mb-1.5">
                    Cycle Payout Maturity Window
                  </label>
                  <p className="text-xs text-themed-dim mb-2">
                    When a pay cycle closes, choose whether a post keeps
                    earning bonus/CPM pay for a further window, or stops
                    cold the moment the cycle closes.
                  </p>
                  <div
                    className="flex flex-wrap gap-2"
                    role="group"
                    aria-label="Cycle payout maturity window"
                  >
                    {(
                      [
                        [
                          null,
                          "Platform default",
                          "Follow the admin-wide setting.",
                        ],
                        [
                          "CYCLE_ONLY",
                          "Cycle only",
                          "Earnings stop the moment the cycle closes.",
                        ],
                        [
                          "MATURITY_WINDOW",
                          "Maturity window",
                          "Keep earning bonuses/CPM for a window after close.",
                        ],
                      ] as const
                    ).map(([value, label, help]) => (
                      <button
                        key={label}
                        type="button"
                        onClick={() =>
                          updateSettingsField("cyclePayoutMode", value)
                        }
                        aria-pressed={paymentSettings.cyclePayoutMode === value}
                        className={`text-left text-xs px-3 py-2 rounded-lg border transition-colors ${
                          paymentSettings.cyclePayoutMode === value
                            ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                            : "border-themed text-themed-muted hover:text-themed"
                        }`}
                      >
                        <span className="font-medium">{label}</span>
                        <span className="block text-themed-dim mt-0.5">
                          {help}
                        </span>
                      </button>
                    ))}
                  </div>
                  {paymentSettings.cyclePayoutMode === "MATURITY_WINDOW" && (
                    <div className="mt-3 max-w-[220px]">
                      <label className="block text-xs text-themed-muted mb-1.5">
                        Maturity window (days after close)
                      </label>
                      <Input
                        type="number"
                        min={1}
                        max={365}
                        value={paymentSettings.maturityWindowDays ?? ""}
                        placeholder="Platform default"
                        aria-label="Maturity window in days after close"
                        onChange={(e) => {
                          if (e.target.value === "") {
                            updateSettingsField("maturityWindowDays", null);
                            return;
                          }
                          const n = parseInt(e.target.value, 10);
                          updateSettingsField(
                            "maturityWindowDays",
                            isNaN(n) ? null : Math.min(365, Math.max(1, n)),
                          );
                        }}
                      />
                      <p className="text-xs text-themed-dim mt-1.5">
                        Leave blank to use the platform default (14 days
                        unless an admin changed it).
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </GlassCard>
          </div>

          <div className="flex justify-end">
            <Button onClick={savePaymentSettings} isLoading={savingSettings}>
              <Save size={16} className="mr-1.5" />
              Save Payment Settings
            </Button>
          </div>
        </div>
      )}

      {/* Tab navigation. `components/ui/Tabs` is THE tab bar (Ripple V2.1) and
          its own docblock calls a third hand-rolled implementation a failed
          unit — this page was exactly that: two bare <button>s in a plain
          <div>, so the strip carried no `role="tablist"`, no `role="tab"` and
          no `aria-selected`. Assistive tech was handed two unlabelled buttons
          where the page has a tab set. The primitive's underline variant
          already renders the bottom rule and the 2px Klein active border this
          markup hand-rolled, so this is a delete, not a restyle. */}
      <Tabs<ActiveTab>
        items={PAYMENTS_TABS}
        value={activeTab}
        onChange={setActiveTab}
        label="Payments view"
      />

      {/* Tab content */}
      {activeTab === "cycles" ? (
        <motion.div
          key="cycles"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          className="space-y-6"
        >
          {/* Cycle date-range filter */}
          {payCycles.length > 1 && (
            <div className="flex flex-col gap-1.5 sm:max-w-xs">
              <label className="text-xs font-medium text-themed-dim">
                Pay cycle
              </label>
              <select
                value={cycleFilter}
                onChange={(e) => {
                  const next = e.target.value;
                  setCycleFilter(next);
                  if (next) setExpandedId(next);
                }}
                className="glass-input px-4 py-2 text-sm rounded-xl"
                aria-label="Select pay-cycle date range"
              >
                <option value="">All date ranges</option>
                {payCycles.map((cycle) => (
                  <option key={cycle.id} value={cycle.id}>
                    {formatCycleRange(cycle)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Pay Cycles List */}
          {cyclesLoading ? (
            <div className="flex items-center justify-center py-12">
              <Spinner size="md" />
            </div>
          ) : payCycles.length === 0 ? (
            <GlassCard>
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <Calendar className="h-10 w-10 text-themed-dim mb-3" />
                <p className="text-sm text-themed-muted mb-1">
                  No pay cycles yet.
                </p>
                <p className="text-xs text-themed-dim mb-4">
                  Create a pay cycle to start tracking creator payments.
                </p>
                <Button size="sm" onClick={() => setShowCreateModal(true)}>
                  <Plus className="w-4 h-4 mr-2" />
                  New Pay Cycle
                </Button>
              </div>
            </GlassCard>
          ) : (
            <div className="space-y-4">
              {displayedPayCycles.map((cycle) => (
                <GlassCard key={cycle.id} className="!p-0 overflow-hidden">
                  <button
                    onClick={() =>
                      setExpandedId(expandedId === cycle.id ? null : cycle.id)
                    }
                    className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="w-3 h-3 rounded-full shrink-0"
                        style={{ backgroundColor: cycle.campaign.color }}
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-themed truncate">
                          {formatCycleRange(cycle)}
                        </p>
                        <p className="text-xs text-themed-muted">
                          {cycle.status === "OPEN"
                            ? "Live accrued owed"
                            : "Locked owed"}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      {cycleStatusBadge(cycle.status)}
                      <div className="text-right">
                        <span className="text-sm font-semibold text-themed">
                          {fmtMoneyShort(cycle.totalOwed ?? 0)}
                        </span>
                        <p className="text-[11px] text-themed-dim leading-tight">
                          owed
                        </p>
                      </div>
                      {expandedId === cycle.id ? (
                        <ChevronUp className="w-4 h-4 text-themed-dim" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-themed-dim" />
                      )}
                    </div>
                  </button>

                  {cycle.status === "CLOSED" && <PayCycleDispatchNotice
                    cycleId={cycle.id}
                    pending={cycle.dispatchPending === true}
                    canRetry={cycle.canRetryWiseBatch === true}
                    onRefresh={fetchPayCycles}
                  />}
                  <AnimatePresence>
                    {expandedId === cycle.id && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        className="overflow-hidden border-t border-themed"
                      >
                        <PaymentsCreatorRoster cycle={cycle} />

                        {/* Pay stack 3 — cycle payout maturity window. Only present
                            on a CLOSED cycle whose campaign was on MATURITY_WINDOW
                            mode at close time. PENDING/PARTIAL = window still open (a
                            rolling top-up may already be accruing, shown in the violet
                            "still earning" box below); READY/HELD get an actionable
                            confirm/retry button; SETTLED/SKIPPED are terminal, shown
                            for the record only. */}
                        {cycle.maturitySettlement && (
                          <div
                            className={`flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-themed ${
                              cycle.maturitySettlement.status === "HELD"
                                ? "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]"
                                : cycle.maturitySettlement.status === "READY"
                                  ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]"
                                  : cycle.maturityAccrual
                                    ? "bg-[var(--surface-secondary)]"
                                    : ""
                            }`}
                          >
                            <div className="flex items-center gap-2 text-[11px]">
                              {cycle.maturitySettlement.status === "PENDING" && (
                                <>
                                  <Clock className="w-3.5 h-3.5 text-themed-dim shrink-0" />
                                  <span className="text-themed-dim">
                                    Maturity window open until{" "}
                                    <span className="font-medium text-themed-muted">
                                      {format(
                                        new Date(cycle.maturitySettlement.windowEndsAt),
                                        "MMM d, yyyy",
                                      )}
                                    </span>
                                    . This post can still earn bonuses/CPM until then.
                                  </span>
                                </>
                              )}
                              {cycle.maturitySettlement.status === "PARTIAL" && (
                                <>
                                  <TrendingUp className="w-3.5 h-3.5 text-themed-muted shrink-0" />
                                  <span className="text-themed-muted">
                                    Rolling top-ups active, window open until{" "}
                                    <span className="font-medium text-themed">
                                      {format(
                                        new Date(cycle.maturitySettlement.windowEndsAt),
                                        "MMM d, yyyy",
                                      )}
                                    </span>
                                    . Extra earnings pay out as later cycles close.
                                  </span>
                                </>
                              )}
                              {cycle.maturitySettlement.status === "READY" && (
                                <>
                                  <DollarSign className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0" />
                                  <span className="text-themed-muted">
                                    Maturity top-up ready:{" "}
                                    <span className="font-semibold text-themed">
                                      {fmtMoneyShort(
                                        (cycle.maturitySettlement.totalDeltaCents ?? 0) / 100,
                                      )}
                                    </span>{" "}
                                    earned since this cycle closed.
                                  </span>
                                </>
                              )}
                              {/* HELD copy is driven by the recorded reason, not
                                  assumed. This block used to hardcode "not enough
                                  escrow to cover it. Fund your balance and retry."
                                  for EVERY hold — actively wrong for a FROZEN
                                  account, where the alert simultaneously said
                                  "Requires owner unfreeze, not a top-up", and for
                                  NO_ACCOUNT, where there is no balance to fund
                                  yet. An unrecorded/legacy reason renders as an
                                  explicit unknown rather than defaulting to
                                  either real cause. */}
                              {cycle.maturitySettlement.status === "HELD" && (
                                <MaturityHeldNotice
                                  totalDeltaCents={cycle.maturitySettlement.totalDeltaCents}
                                  heldReason={cycle.maturitySettlement.heldReason}
                                  formatMoney={fmtMoneyShort}
                                />
                              )}
                              {/* SETTLED never reads totalDeltaCents: that is the
                                  last wave's incremental remainder, which is 0 by
                                  construction on a settlement whose earlier waves
                                  already covered it, so this line announced
                                  "$0.00" for a window that had paid $80.

                                  Round 6 — it does not read a single "not FAILED"
                                  total either. Every maturity payment row is born
                                  PENDING (dispatch is a separate brand action), so
                                  that figure labelled money as "settled" before a
                                  cent had moved, and its being 0 could equally mean
                                  "nothing was owed" or "every payout failed". The
                                  three states are now rendered as three distinct
                                  sentences: paid out, still awaiting payout, and
                                  failed-and-still-owed. */}
                              {cycle.maturitySettlement.status === "SETTLED" && (
                                <>
                                  {cycle.maturitySettlement.failedCents > 0 ? (
                                    <AlertOctagon className="w-3.5 h-3.5 text-[var(--color-danger)] shrink-0" />
                                  ) : cycle.maturitySettlement.reconcilingCents > 0 ? (
                                    /* Not a green check: some of this money was
                                       dispatched and the provider never
                                       confirmed it moved. A settled-looking
                                       tick over an unconfirmed transfer is the
                                       exact false reassurance this bucket
                                       exists to remove. */
                                    <Clock className="w-3.5 h-3.5 text-[var(--color-warning)] shrink-0" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--color-success)] shrink-0" />
                                  )}
                                  <span className="text-themed-dim">
                                    {cycle.maturitySettlement.paidOutCents > 0 && (
                                      <>
                                        Maturity top-up paid out:{" "}
                                        <span className="font-medium text-themed-muted">
                                          {fmtMoneyShort(
                                            cycle.maturitySettlement.paidOutCents / 100,
                                          )}
                                        </span>
                                        .{" "}
                                      </>
                                    )}
                                    {cycle.maturitySettlement.reconcilingCents > 0 && (
                                      <>
                                        <span className="font-medium text-themed-muted">
                                          {fmtMoneyShort(
                                            cycle.maturitySettlement.reconcilingCents /
                                              100,
                                          )}
                                        </span>{" "}
                                        sent but not confirmed by the payment
                                        provider, reconciling.{" "}
                                      </>
                                    )}
                                    {cycle.maturitySettlement.awaitingPayoutCents > 0 && (
                                      <>
                                        <span className="font-medium text-themed-muted">
                                          {fmtMoneyShort(
                                            cycle.maturitySettlement.awaitingPayoutCents /
                                              100,
                                          )}
                                        </span>{" "}
                                        awaiting payout.{" "}
                                      </>
                                    )}
                                    {cycle.maturitySettlement.paidOutCents === 0 &&
                                      cycle.maturitySettlement.reconcilingCents === 0 &&
                                      cycle.maturitySettlement.awaitingPayoutCents === 0 &&
                                      /* All three zero → the window genuinely owed
                                         nothing. With failures present this line
                                         must NOT claim that, but it still has to say
                                         SOMETHING: leaving it empty rendered a bare
                                         icon floating next to blank space (caught in
                                         visual review). The amount and the action
                                         live in the red block below. */
                                      (cycle.maturitySettlement.failedCents === 0 ? (
                                        <>Maturity window closed, nothing additional owed.</>
                                      ) : (
                                        <>Maturity window closed, no top-up was paid out.</>
                                      ))}
                                  </span>
                                </>
                              )}
                              {cycle.maturitySettlement.status === "SKIPPED" && (
                                <span className="text-themed-dim">
                                  Maturity window closed, nothing additional earned.
                                </span>
                              )}
                            </div>
                            {(cycle.maturitySettlement.status === "READY" ||
                              cycle.maturitySettlement.status === "HELD") && (
                              <Button
                                size="sm"
                                variant={
                                  cycle.maturitySettlement.status === "HELD"
                                    ? "secondary"
                                    : "primary"
                                }
                                onClick={() => handleSettleMaturity(cycle)}
                                isLoading={settlingId === cycle.id}
                              >
                                <DollarSign className="w-3.5 h-3.5 mr-1.5" />
                                {cycle.maturitySettlement.status === "HELD"
                                  ? "Retry top-up"
                                  : "Confirm top-up"}
                              </Button>
                            )}
                            {/* Round 6 — "owed, but we failed to pay it". A
                                definitive dispatch failure reverses the cents back
                                into the reservation, so the creator is STILL OWED
                                while every "paid" figure correctly reads zero. The
                                terminal copy used to render "nothing additional
                                owed" in exactly that situation, which is the state
                                a missing payout credential or unconfigured treasury
                                produces — i.e. it lies precisely when it matters.
                                Rendered for ANY status (a PARTIAL settlement can
                                carry failed rows too), full-width and in the error
                                palette, and it names the action rather than just
                                reporting a number. */}
                            {cycle.maturitySettlement.failedCents > 0 && (
                              <div className="w-full mt-1 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3.5 py-3">
                                <div className="flex items-start gap-2">
                                  <AlertOctagon className="w-4 h-4 text-[var(--color-danger)] shrink-0 mt-0.5" />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-[var(--color-danger)]">
                                      {fmtMoneyShort(
                                        cycle.maturitySettlement.failedCents / 100,
                                      )}{" "}
                                      of maturity top-ups failed to pay out, creators
                                      are still owed it
                                    </p>
                                    <p className="text-[11px] text-themed-muted mt-0.5">
                                      These payouts were reversed, so the money never
                                      reached the creator. Open the payment below and
                                      use Retry to send it again.
                                    </p>
                                  </div>
                                </div>
                              </div>
                            )}
                            {/* Rolling live-accrual — owner ruling: an old post that
                                keeps earning (view bonus / CPM) after close must SHOW
                                how much extra it has accrued and that it pays out with
                                the current cycle. Visually distinct (violet, TrendingUp)
                                so it never reads as a normal current-cycle payout. Only
                                on an open window (PENDING/PARTIAL) with a positive
                                delta — maturityAccrual is omitted server-side otherwise. */}
                            {cycle.maturityAccrual &&
                              cycle.maturityAccrual.totalDeltaCents > 0 && (
                                <div className="w-full mt-1 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3.5 py-3">
                                  <div className="flex items-start gap-2">
                                    <TrendingUp className="w-4 h-4 text-themed-muted shrink-0 mt-0.5" />
                                    <div className="min-w-0 flex-1">
                                      <p className="text-xs font-semibold text-themed-muted">
                                        Still earning:{" "}
                                        {fmtMoneyShort(
                                          cycle.maturityAccrual.totalDeltaCents / 100,
                                        )}{" "}
                                        extra since this cycle closed
                                      </p>
                                      <p className="text-[11px] text-themed-dim mt-0.5">
                                        Bonus &amp; CPM this post kept earning after close
                                        {cycle.maturityAccrual.originCycle && (
                                          <>
                                            {" "}
                                            (
                                            {format(
                                              new Date(
                                                cycle.maturityAccrual.originCycle.periodStart,
                                              ),
                                              "MMM d",
                                            )}{" "}
                                            –{" "}
                                            {format(
                                              new Date(
                                                cycle.maturityAccrual.originCycle.periodEnd,
                                              ),
                                              "MMM d",
                                            )}
                                            )
                                          </>
                                        )}
                                        . Pays out with the current cycle.
                                      </p>
                                      <ul className="mt-2 space-y-1">
                                        {cycle.maturityAccrual.entries.map((e) => (
                                          <li
                                            key={e.creatorId}
                                            className="flex items-center justify-between text-[11px]"
                                          >
                                            <span className="text-themed-muted truncate pr-2">
                                              {e.name ?? "Creator"}
                                            </span>
                                            <span className="font-medium text-themed-muted shrink-0">
                                              +{fmtMoneyShort(e.deltaCents / 100)}
                                            </span>
                                          </li>
                                        ))}
                                      </ul>
                                    </div>
                                  </div>
                                </div>
                              )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-themed">
                          {/* Proof-of-count: when the brand last froze the views
                              for this cycle. Left side = the audit line; right =
                              actions. capturedAt is a real instant → local time. */}
                          <p className="text-[11px] text-themed-dim">
                            {cycle.latestViewSnapshot ? (
                              <>
                                Views counted{" "}
                                <span className="font-medium text-themed-muted">
                                  {format(
                                    new Date(cycle.latestViewSnapshot.capturedAt),
                                    "MMM d, yyyy 'at' h:mm a",
                                  )}
                                </span>{" "}
                                · {cycle.latestViewSnapshot.totalViews.toLocaleString()} views ·{" "}
                                {fmtMoneyShort(cycle.latestViewSnapshot.totalOwed)}
                              </>
                            ) : (
                              "Views not yet counted for this cycle"
                            )}
                          </p>
                          <div className="flex items-center gap-2">
                            {cycle.status === "OPEN" &&
                              isPayCyclePayday(cycle) && (
                                <label
                                  className="flex items-center gap-1.5 text-[11px] text-themed-muted cursor-pointer select-none"
                                  title="Counts views through the moment you snapshot, including today's posts up to now. Anything posted after this snapshot rolls into the next cycle."
                                >
                                  <input
                                    type="checkbox"
                                    checked={captureThrough[cycle.id] ?? true}
                                    onChange={(e) =>
                                      setCaptureThrough((prev) => ({
                                        ...prev,
                                        [cycle.id]: e.target.checked,
                                      }))
                                    }
                                    className="h-3.5 w-3.5 rounded border-themed accent-[var(--color-primary)]"
                                  />
                                  Count views through now
                                </label>
                              )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleSnapshotClick(cycle)}
                              isLoading={snapshottingId === cycle.id}
                              title="Freeze the views counted right now, with a timestamp, as proof of what was paid"
                            >
                              <Camera className="w-3.5 h-3.5 mr-1.5" />
                              Snapshot views now
                            </Button>
                            {cycle.status === "OPEN" && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => handleCloseCycleClick(cycle)}
                                isLoading={closingId === cycle.id}
                              >
                                <Lock className="w-3.5 h-3.5 mr-1.5" />
                                {closeCycleButtonLabel(listWillAutoPay)}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => handleExport(cycle.id)}
                            >
                              <Download className="w-3.5 h-3.5 mr-1.5" />
                              Export CSV
                            </Button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </GlassCard>
              ))}
            </div>
          )}

        </motion.div>
      ) : (
        <motion.div
          key="payments"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
        >
          {paymentsError && payments.length === 0 ? (
            <GlassCard className="max-w-md text-center mx-auto">
              <AlertOctagon className="mx-auto h-12 w-12 text-themed-dim mb-4" />
              <h2 className="text-body-sm mb-2 text-themed">
                Error Loading Payments
              </h2>
              <p className="text-themed-muted mb-4">{paymentsError}</p>
              <Button variant="secondary" size="sm" onClick={fetchPayments}>
                <RefreshCw className="h-4 w-4 mr-2" />
                Retry
              </Button>
            </GlassCard>
          ) : (
            <GlassCard>
              <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
                <MeaningIcon meaning="money" icon={DollarSign} className="h-4 w-4" />
                <h2 className="text-body-sm text-themed">
                  All Payments
                </h2>
                <Badge variant="glass" className="ml-auto">
                  {allPaymentRows.length} payment
                  {allPaymentRows.length !== 1 ? "s" : ""}
                </Badge>
              </div>

              {allPaymentRows.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <DollarSign className="h-10 w-10 text-themed-dim mb-3" />
                  <p className="text-sm text-themed-muted mb-1">
                    No payments yet. Close a pay cycle to generate payments.
                  </p>
                  <p className="text-xs text-themed-dim mb-4">
                    You can also record a one-off payment manually.
                  </p>
                  <Button
                    size="sm"
                    onClick={() => setShowAddPaymentModal(true)}
                  >
                    <Plus className="w-4 h-4 mr-2" />
                    Add Payment
                  </Button>
                </div>
              ) : (
                <div className="overflow-x-auto -mx-6">
                  <table className="w-full min-w-[900px]">
                    <thead>
                      <tr className="border-b border-themed">
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          Creator
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          UGC Deal
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          Amount
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          Method
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          Status
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          Date
                        </th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {allPaymentRows.map((row) => {
                        const isMaturity = row.rowKind === "MATURITY_PAYMENT";
                        const MethodIcon = getMethodIcon(row.method ?? "");
                        const isActionLoading = actionLoadingId === row.id;
                        const rowDisabled = disabledReason(row);
                        // PayNowModal target — construct the payout record (its
                        // creatorId/method are non-null; a maturity row may carry
                        // null, coerced to "" so a detached row degrades to the
                        // modal's no-creator-info state rather than crashing).
                        const payNowRecord: PayNowPaymentRecord = {
                          id: row.id,
                          creatorId: row.creatorId ?? "",
                          amount: row.amount,
                          currency: row.currency,
                          method: row.method ?? "",
                          status: row.status,
                          creator: row.creator,
                          deletedCreatorName: row.deletedCreatorName,
                          deletedCreatorEmail: row.deletedCreatorEmail,
                          campaign: row.campaign,
                        };

                        return (
                          <tr
                            key={`${row.rowKind}-${row.id}`}
                            className={`border-b border-themed last:border-0 transition-colors ${
                              isMaturity
                                ? "bg-[var(--surface-secondary)] hover:bg-[var(--surface-secondary)]"
                                : "hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {/* Maturity top-ups get a violet left rail + tint so an
                                old post's extra earnings never read as a normal
                                current-cycle payout (owner ruling: must look
                                different). Rail lives on the leftmost cell. */}
                            <td
                              className={`px-4 py-3 text-sm ${
                                isMaturity
                                  ? "border-l-2 border-l-violet-400/70 dark:border-l-violet-400/50"
                                  : ""
                              }`}
                            >
                              <span className="font-medium text-themed">
                                {row.creator?.name ??
                                  row.creator?.email ??
                                  row.deletedCreatorName ??
                                  row.deletedCreatorEmail ??
                                  "Deleted creator"}
                              </span>
                              {isMaturity && (
                                <Badge
                                  variant="glass"
                                  className="ml-2 align-middle text-[10px] uppercase tracking-wide border-themed text-themed-muted"
                                >
                                  Maturity
                                </Badge>
                              )}
                              {isMaturity && row.originCycle && (
                                <p className="mt-0.5 flex items-center gap-1 text-[11px] text-themed-muted">
                                  <TrendingUp className="w-3 h-3 shrink-0" />
                                  Extra from{" "}
                                  {format(
                                    new Date(row.originCycle.periodStart),
                                    "MMM d",
                                  )}{" "}
                                  –{" "}
                                  {format(
                                    new Date(row.originCycle.periodEnd),
                                    "MMM d",
                                  )}
                                </p>
                              )}
                              {row.note && (
                                <p
                                  className="text-xs text-themed-dim truncate max-w-[220px]"
                                  title={row.note}
                                >
                                  {row.note}
                                </p>
                              )}
                            </td>
                            <td className="px-4 py-3 text-sm text-themed-muted">
                              {row.campaign?.name ?? "Deleted UGC deal"}
                            </td>
                            <td className="px-4 py-3 text-sm">
                              <span className="font-semibold text-themed tabular-nums">
                                {formatCurrency(row.amount, row.currency)}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2 text-themed-muted">
                                <MethodIcon className="h-4 w-4" />
                                <span className="text-sm">
                                  {row.provider ?? row.method ?? "—"}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <Badge
                                variant={getStatusBadgeVariant(row.status)}
                              >
                                {row.status}
                              </Badge>
                            </td>
                            <td className="px-4 py-3 text-sm text-themed-muted">
                              {format(new Date(row.createdAt), "MMM d, yyyy")}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                {/* Approve / Mark Sent are the per-Payment manual
                                    lane only — maturity payouts have no such
                                    routes (they go PENDING → dispatch → SENT). */}
                                {!isMaturity && row.status === "PENDING" && (
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    isLoading={isActionLoading}
                                    onClick={() => handleApprove(row.id)}
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                                    Approve
                                  </Button>
                                )}
                                {(row.status === "PENDING" ||
                                  row.status === "APPROVED" ||
                                  row.status === "FAILED") && (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() =>
                                      setPayNowTarget({
                                        record: payNowRecord,
                                        kind: isMaturity
                                          ? "MATURITY_PAYMENT"
                                          : "PAYMENT",
                                      })
                                    }
                                    disabled={rowDisabled !== null}
                                    title={rowDisabled ?? undefined}
                                  >
                                    <Send className="h-3 w-3 mr-1" />
                                    Pay Now
                                  </Button>
                                )}
                                {!isMaturity && row.status === "APPROVED" && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    isLoading={isActionLoading}
                                    onClick={() => handleMarkSent(row.id)}
                                    title="Mark as sent without running a payout"
                                  >
                                    Mark Sent
                                  </Button>
                                )}
                                {(row.status === "SENT" ||
                                  row.status === "CONFIRMED") && (
                                  <span className="text-xs text-[var(--color-success)] font-medium">
                                    Complete
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </GlassCard>
          )}
        </motion.div>
      )}

      {/* Create Pay Cycle Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="New Pay Cycle"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">
              UGC Deal
            </label>
            <select
              value={newCampaignId}
              onChange={(e) => setNewCampaignId(e.target.value)}
              className="glass-input w-full px-4 py-2.5 text-sm rounded-md"
            >
              <option value="">Select UGC deal...</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {showAutoCycleHelper && (
              <p className="mt-1.5 text-xs text-themed-dim">
                Cycles are created automatically for this UGC deal; manual
                cycles are for one-off windows.
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">
              Frequency
            </label>
            <select
              value={newFrequency}
              onChange={(e) =>
                handleNewFrequencyChange(
                  e.target.value as PayCycleCreateFrequency,
                )
              }
              className="glass-input w-full px-4 py-2.5 text-sm rounded-xl"
            >
              <option value="WEEKLY">Weekly</option>
              <option value="BIWEEKLY">Bi-weekly</option>
              <option value="MONTHLY">Monthly</option>
              <option value="CUSTOM">Custom</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1.5">
                Start Date
              </label>
              <DateField
                value={newStart}
                onChange={handleNewStartChange}
                ariaLabel="Start Date"
                placeholder="Pick a date"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1.5">
                End Date
              </label>
              <DateField
                value={newEnd}
                onChange={setNewEnd}
                ariaLabel="End Date"
                placeholder="Pick a date"
              />
            </div>
          </div>

          {newFrequency === "CUSTOM" && (
            <p className="text-xs text-themed-dim">
              Pick the exact start and end dates, up to{" "}
              {CUSTOM_CYCLE_MAX_DAYS} days. A custom cycle runs once and does
              not repeat: create the next one whenever you need it.
            </p>
          )}

          <Button
            className="w-full"
            onClick={handleCreateCycle}
            isLoading={isCreating}
            disabled={!newCampaignId || !newStart || !newEnd}
          >
            Create Pay Cycle
          </Button>
        </div>
      </Modal>

      {/* Add Payment Modal — records a manual (out-of-band) payment. */}
      <AddPaymentModal
        isOpen={showAddPaymentModal}
        onClose={() => setShowAddPaymentModal(false)}
        campaigns={campaigns}
        onCreated={fetchPayments}
      />

      {/* Pay Now Modal — drives either the per-Payment or the maturity payout
          rail depending on the target's kind. */}
      <PayNowModal
        payment={payNowTarget?.record ?? null}
        kind={payNowTarget?.kind ?? "PAYMENT"}
        onClose={() => setPayNowTarget(null)}
        onPaid={() => {
          fetchPayments();
          fetchMaturityPayments();
        }}
      />

      {/* Wrong-cycle guardrail — shown BEFORE the snapshot POST fires or the
          close-confirm modal opens, when the brand just clicked a
          just-started cycle while a completed cycle is still open (real
          incident, see CLAUDE.md). Client-side only, no API changes. */}
      <Modal
        isOpen={wrongCycleWarning !== null}
        onClose={() => setWrongCycleWarning(null)}
        title="Wrong cycle?"
      >
        {wrongCycleWarning && (
          <div className="space-y-5">
            <div className="flex gap-3">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]">
                <AlertOctagon className="h-5 w-5" />
              </div>
              <p className="text-sm leading-relaxed text-themed-muted">
                <span className="font-semibold text-themed">
                  {formatCycleRange(wrongCycleWarning.target)}
                </span>{" "}
                started{" "}
                {formatUtcCalendarDate(
                  wrongCycleWarning.target.periodStart,
                  "MMM d, yyyy",
                )}
                , but the completed cycle{" "}
                <span className="font-semibold text-themed">
                  {formatCycleRange(wrongCycleWarning.suggested)}
                </span>{" "}
                is still open. Which one did you mean?
              </p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleWrongCycleSecondary}
              >
                Continue with this cycle
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={handleWrongCyclePrimary}
              >
                {wrongCycleWarning.action === "snapshot" ? "Snapshot" : "Close"}{" "}
                {formatCycleRange(wrongCycleWarning.suggested)} instead
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Close Pay Cycle & Pay — explicit confirm before the close triggers the
          ACH debit + Stripe Connect payouts (no silent auto-pay). The button label,
          enabled state, and body copy are resolved from the server route + balanceState
          inside CloseCycleConfirmModal (§4.1), which also owns the double-click guard. */}
      <CloseCycleConfirmModal
        isOpen={confirmCloseCycle !== null}
        cycleTotalOwed={confirmCloseCycle?.totalOwed ?? null}
        route={resolvedRoute}
        wiseSplit={wiseSplit}
        connectPreview={fundingPreview}
        railSummary={railSummary}
        loading={fundingPreviewLoading}
        previewError={previewError}
        driftMessage={driftMessage}
        closing={
          confirmCloseCycle !== null && closingId === confirmCloseCycle.id
        }
        onRefreshPreview={() => setPreviewNonce((n) => n + 1)}
        onConfirm={confirmCloseAndPay}
        onClose={() => setConfirmCloseCycle(null)}
      />
    </div>
  );
}
