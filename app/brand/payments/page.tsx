"use client";

import { useEffect, useState, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Spinner } from "@/components/ui/Spinner";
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
  Download,
  Lock,
  Plus,
  Users,
  Save,
  Trash2,
  Info,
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
import { PayNowModal, type PayNowPaymentRecord } from "@/components/brand/PayNowModal";
import { PaymentIntegrationsCard } from "@/components/brand/PaymentIntegrationsCard";
import { PaymentsCreatorRoster } from "@/components/brand/PaymentsCreatorRoster";
import { AddPaymentModal } from "@/components/brand/AddPaymentModal";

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
  approvedAt: string | null;
  sentAt: string | null;
  confirmedAt: string | null;
  /** Free-form note on manually recorded payments (display-only). */
  note: string | null;
  createdAt: string;
  creator: { id: string; name: string | null; email: string };
  campaign: { id: string; name: string };
}

function disabledReason(p: PaymentRecord): string | null {
  if (p.status === "CONFIRMED") return "Already confirmed";
  if (p.status === "SENT") return "Payout in flight, check back soon";
  if (p.status === "FAILED") return null; // allow retry
  return null;
}

interface PaymentSummary {
  totalPaid: number;
  totalPending: number;
  totalFailed: number;
}

interface PaymentsResponse {
  payments: PaymentRecord[];
  summary: PaymentSummary;
}

type PayoutStatus = "PAID" | "PENDING" | "APPROVED" | "FAILED" | "UNPAID";

interface PayCycleEntry {
  id: string;
  creatorId: string;
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  /** CPM earnings line — 0 for cycles computed before the CPM component. */
  cpmPay: number;
  totalPay: number;
  payoutStatus: PayoutStatus;
  creator: { name: string | null; image: string | null };
}

interface PayCycleData {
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
  entries: PayCycleEntry[];
}

interface CampaignOption {
  id: string;
  name: string;
  color: string;
  /** WEEKLY | BIWEEKLY | MONTHLY when auto pay cycles are on, else null. */
  payCycleFrequency?: string | null;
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

type PayCycleFrequency = "NONE" | "WEEKLY" | "BIWEEKLY" | "MONTHLY";
type ViewBonusMode = "REPLACE" | "ADD";
type CpmMode = "ADD" | "REPLACE";
/** The (at most ONE) bonus lane on top of base pay: view bonuses XOR CPM. */
type BonusType = "NONE" | "VIEW_BONUSES" | "CPM";

interface PaymentSettings {
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[];
  viewBonusMode: ViewBonusMode;
  // CPM component. cpmRate is $ per cpmViewUnit views; cpmCapViews bounds
  // the flat-rate segment; cpmTiers pay marginally above thresholds.
  // A deal may have base pay plus AT MOST ONE of {view bonuses, CPM} — the
  // API rejects a save that activates both (one bonus type per campaign).
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[];
  // ADD = CPM pays on top of base pay; REPLACE = the creator earns the
  // higher of base pay or CPM.
  cpmMode: CpmMode;
  // CPM starts counting after this many views (null/0 = from the first view).
  cpmMinViews: number | null;
  payCycleFrequency: PayCycleFrequency;
  // Auto-cycle anchors. null = never configured (legacy rolling cycles).
  // MONTHLY uses the day-of-month (1-28); WEEKLY/BIWEEKLY use the weekday
  // (getUTCDay 0-6). Saving the settings persists the displayed default.
  payCycleAnchorDay: number | null;
  payCycleAnchorWeekday: number | null;
}

type ActiveTab = "cycles" | "payments";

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

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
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

/** Render a creator's per-cycle payout status as a small badge. */
function payoutStatusBadge(status: PayoutStatus) {
  switch (status) {
    case "PAID":
      return <Badge variant="success">Paid</Badge>;
    case "PENDING":
      return <Badge variant="warning">Pending</Badge>;
    case "APPROVED":
      return <Badge variant="default">Approved</Badge>;
    case "FAILED":
      return <Badge variant="error">Failed</Badge>;
    default:
      return <Badge variant="glass">Unpaid</Badge>;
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

  // Payments state
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [summary, setSummary] = useState<PaymentSummary>({
    totalPaid: 0,
    totalPending: 0,
    totalFailed: 0,
  });
  const [paymentsError, setPaymentsError] = useState("");
  const [paymentsLoading, setPaymentsLoading] = useState(true);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [payNowTarget, setPayNowTarget] = useState<PayNowPaymentRecord | null>(null);

  // Pay cycles state
  const [payCycles, setPayCycles] = useState<PayCycleData[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [cyclesLoading, setCyclesLoading] = useState(true);
  const [campaignFilter, setCampaignFilter] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);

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
    payCycleFrequency: "NONE",
    payCycleAnchorDay: null,
    payCycleAnchorWeekday: null,
  });
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  // Bonus-type choice (one per campaign): None | View bonuses | CPM. Seeded
  // from the loaded settings; switching lanes clears the other lane's inputs
  // on save. A LEGACY campaign with BOTH active loads as "BOTH" and must
  // pick one before the next save (the API rejects both).
  const [bonusType, setBonusType] = useState<BonusType | "BOTH">("NONE");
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
      const json: PaymentsResponse = await res.json();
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

  const fetchPayCycles = useCallback(() => {
    const params = new URLSearchParams();
    if (campaignFilter) params.set("campaignId", campaignFilter);
    setCyclesLoading(true);
    fetch(`/api/brand/pay-cycles?${params}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setPayCycles)
      .catch(() => toast.error("Failed to load pay cycles"))
      .finally(() => setCyclesLoading(false));
  }, [campaignFilter, toast]);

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
        payCycleFrequency: (data.payCycleFrequency ?? "NONE") as PayCycleFrequency,
        payCycleAnchorDay: data.payCycleAnchorDay ?? null,
        payCycleAnchorWeekday: data.payCycleAnchorWeekday ?? null,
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
    fetchCampaigns();
    fetchPaymentSettings();
  }, [fetchPayments, fetchCampaigns, fetchPaymentSettings]);

  // Pay cycles depend on campaignFilter; re-fetch when it changes
  useEffect(() => {
    fetchPayCycles();
  }, [fetchPayCycles]);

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

  const addCpmTierRow = () => {
    setPaymentSettings((prev) => ({
      ...prev,
      cpmTiers: [...prev.cpmTiers, { views: 0, ratePerUnit: 0 }],
    }));
  };

  const updateCpmTier = (
    index: number,
    field: keyof CpmTier,
    value: number,
  ) => {
    setPaymentSettings((prev) => ({
      ...prev,
      cpmTiers: prev.cpmTiers.map((t, i) =>
        i === index ? { ...t, [field]: value } : t,
      ),
    }));
  };

  const removeCpmTier = (index: number) => {
    setPaymentSettings((prev) => ({
      ...prev,
      cpmTiers: prev.cpmTiers.filter((_, i) => i !== index),
    }));
  };

  const savePaymentSettings = async () => {
    // One bonus type per campaign: a legacy both-active deal must pick a
    // lane before saving (the API rejects a payload activating both).
    if (bonusType === "BOTH") {
      toast.error(
        "Choose either view bonuses or CPM pay before saving. One bonus type per campaign for now.",
      );
      return;
    }
    setSavingSettings(true);
    try {
      // The non-selected lane saves EMPTY so switching lanes cleanly clears
      // the old one (the inputs for it are hidden in the editor anyway).
      const bonusesSelected = bonusType === "VIEW_BONUSES";
      const cpmSelected = bonusType === "CPM";
      const body = {
        paymentPerVideo: paymentSettings.paymentPerVideo ?? null,
        basePayMinViews: paymentSettings.basePayMinViews ?? 0,
        viewBonuses: bonusesSelected
          ? paymentSettings.viewBonuses.filter(
              (vb) => vb.views > 0 || vb.bonus > 0,
            )
          : [],
        viewBonusMode: paymentSettings.viewBonusMode,
        cpmRate: cpmSelected ? (paymentSettings.cpmRate ?? null) : null,
        cpmViewUnit: paymentSettings.cpmViewUnit || 1000,
        cpmCapViews: cpmSelected ? (paymentSettings.cpmCapViews ?? null) : null,
        // Drop unfinished tier rows (a threshold of 0 is not a valid tier).
        cpmTiers: cpmSelected
          ? paymentSettings.cpmTiers.filter((t) => t.views > 0)
          : [],
        cpmMode: paymentSettings.cpmMode,
        cpmMinViews: cpmSelected ? (paymentSettings.cpmMinViews ?? null) : null,
        payCycleFrequency: paymentSettings.payCycleFrequency,
        // Persist exactly what the anchor selector shows: when the brand has
        // never set an anchor the selector displays the default (1st of the
        // month / Monday), so saving with that frequency stores the default.
        payCycleAnchorDay:
          paymentSettings.payCycleFrequency === "MONTHLY"
            ? (paymentSettings.payCycleAnchorDay ?? 1)
            : paymentSettings.payCycleAnchorDay,
        payCycleAnchorWeekday:
          paymentSettings.payCycleFrequency === "WEEKLY" ||
          paymentSettings.payCycleFrequency === "BIWEEKLY"
            ? (paymentSettings.payCycleAnchorWeekday ?? 1)
            : paymentSettings.payCycleAnchorWeekday,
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
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSavingSettings(false);
    }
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

  const handleCloseCycle = async (id: string) => {
    setClosingId(id);
    try {
      const res = await fetch(`/api/brand/pay-cycles/${id}/close`, {
        method: "POST",
      });
      if (!res.ok) {
        const data = await res.json();
        toast.error(data.error ?? "Failed to close pay cycle");
        return;
      }
      toast.success("Pay cycle closed");
      fetchPayCycles();
    } catch {
      toast.error("Failed to close pay cycle");
    } finally {
      setClosingId(null);
    }
  };

  const handleExport = (payCycleId: string) => {
    window.open(`/api/brand/export?type=pay-cycle&id=${payCycleId}`, "_blank");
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
      color: totalOwed > 0 ? "text-amber-500" : "text-themed-dim",
    },
    {
      label: "Total Paid",
      value: formatCurrency(summary.totalPaid),
      icon: DollarSign,
      color: "text-emerald-500",
    },
    {
      label: "Total Pending",
      value: formatCurrency(summary.totalPending),
      icon: Clock,
      color: summary.totalPending > 0 ? "text-amber-500" : "text-themed-dim",
    },
    {
      label: "Open Cycles",
      value: openCyclesCount.toString(),
      icon: Calendar,
      color: openCyclesCount > 0 ? "text-blue-500" : "text-themed-dim",
    },
  ];

  // New Pay Cycle modal: the auto-cycles helper only applies to the brand's
  // program campaign — creator copies inherit payCycleFrequency for display
  // but never mint automatic cycles.
  const newCycleCampaign = campaigns.find((c) => c.id === newCampaignId);
  const showAutoCycleHelper =
    newCycleCampaign?.isProgramCampaign === true &&
    newCycleCampaign.payCycleFrequency != null;

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            Creator{" "}
            <span className="font-display italic text-blue-600 dark:text-blue-400">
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
              else fetchPayments();
            }}
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
        </div>
      </div>

      {/* Payment Integrations (PayPal + Wise) — set up before reviewing payments */}
      <PaymentIntegrationsCard />

      {/* Inline payment error banner */}
      {paymentsError && payments.length > 0 && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-300">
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
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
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
            <GlassCard>
              <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                <Calendar className="h-5 w-5 text-pink-500 dark:text-pink-400" />
                <h2 className="text-base font-semibold text-themed">Pay Cycle</h2>
              </div>
              <div className="space-y-4">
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
                    className="glass-input w-full px-4 py-2.5 text-sm rounded-xl"
                  >
                    <option value="NONE">None</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="BIWEEKLY">Bi-weekly</option>
                    <option value="MONTHLY">Monthly</option>
                  </select>
                </div>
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
                      className="glass-input w-full px-4 py-2.5 text-sm rounded-xl"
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
                      className="glass-input w-full px-4 py-2.5 text-sm rounded-xl"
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
            <GlassCard>
              <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                <DollarSign className="h-5 w-5 text-amber-500 dark:text-amber-400" />
                <h2 className="text-base font-semibold text-themed">
                  Payment Structure
                </h2>
              </div>
              <div className="space-y-5">
                <div className="flex items-start gap-2 text-xs text-themed-dim">
                  <Info className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                  <p>
                    New rates apply only to videos posted from this point
                    forward. Existing videos keep their original rate.
                  </p>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label className="block text-sm font-medium text-themed-muted mb-1.5">
                      Base Pay per Video ($)
                    </label>
                    <Input
                      type="number"
                      min={0}
                      step={0.01}
                      value={paymentSettings.paymentPerVideo ?? ""}
                      placeholder="0.00"
                      onChange={(e) =>
                        updateSettingsField(
                          "paymentPerVideo",
                          e.target.value === ""
                            ? null
                            : parseFloat(e.target.value),
                        )
                      }
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-themed-muted mb-1.5">
                      Min Views for Base Pay
                    </label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={
                        paymentSettings.basePayMinViews === 0
                          ? ""
                          : String(paymentSettings.basePayMinViews)
                      }
                      placeholder="0"
                      onChange={(e) => {
                        const digits = e.target.value.replace(/[^0-9]/g, "");
                        updateSettingsField(
                          "basePayMinViews",
                          digits === "" ? 0 : parseInt(digits, 10),
                        );
                      }}
                    />
                  </div>
                </div>

                {/* Bonus type — at most ONE of view bonuses / CPM per deal */}
                <div className="border-t border-themed pt-4">
                  <label className="block text-sm font-medium text-themed-muted mb-1.5">
                    Bonus Type
                  </label>
                  <p className="text-xs text-themed-dim mb-3">
                    One bonus type per campaign for now. Pick view bonuses or
                    CPM pay on top of base pay, or neither.
                  </p>
                  {bonusType === "BOTH" && (
                    <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-300">
                      This campaign currently has both view bonuses and CPM
                      pay from before. Existing videos keep paying both, but
                      saving these settings requires choosing one.
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Bonus type">
                    {(
                      [
                        ["NONE", "None"],
                        ["VIEW_BONUSES", "View bonuses"],
                        ["CPM", "CPM pay"],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setBonusType(value)}
                        aria-pressed={bonusType === value}
                        className={`text-xs px-3 py-1.5 rounded-lg border transition-colors ${
                          bonusType === value
                            ? "border-blue-500/60 bg-blue-500/15 text-blue-600 dark:text-blue-300 font-medium"
                            : "border-themed text-themed-muted hover:text-themed"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* CPM component — exclusive with view bonuses (Bonus Type) */}
                {(bonusType === "CPM" || bonusType === "BOTH") && (
                <div className="border-t border-themed pt-4">
                  <label className="block text-sm font-medium text-themed-muted mb-1.5">
                    CPM Pay (per views)
                  </label>
                  <p className="text-xs text-themed-dim mb-3">
                    Pays per view block, e.g. $2 per 1,000 views.
                  </p>
                  <div className="grid gap-4 md:grid-cols-3">
                    <div>
                      <label className="block text-xs text-themed-dim mb-1.5">
                        Rate ($)
                      </label>
                      <Input
                        type="number"
                        min={0}
                        step={0.01}
                        value={paymentSettings.cpmRate ?? ""}
                        placeholder="0.00"
                        aria-label="CPM rate in dollars"
                        onChange={(e) =>
                          updateSettingsField(
                            "cpmRate",
                            e.target.value === ""
                              ? null
                              : parseFloat(e.target.value),
                          )
                        }
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-themed-dim mb-1.5">
                        Per how many views
                      </label>
                      <Input
                        type="number"
                        min={1}
                        value={paymentSettings.cpmViewUnit || ""}
                        placeholder="1000"
                        aria-label="CPM view unit"
                        onChange={(e) => {
                          const n = parseInt(e.target.value, 10);
                          updateSettingsField(
                            "cpmViewUnit",
                            isNaN(n) ? 1000 : Math.max(1, n),
                          );
                        }}
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-themed-dim mb-1.5">
                        View cap (optional)
                      </label>
                      <Input
                        type="number"
                        min={0}
                        value={paymentSettings.cpmCapViews ?? ""}
                        placeholder="e.g. 500000"
                        aria-label="CPM view cap"
                        onChange={(e) =>
                          updateSettingsField(
                            "cpmCapViews",
                            e.target.value === ""
                              ? null
                              : parseInt(e.target.value, 10) || 0,
                          )
                        }
                      />
                    </div>
                  </div>

                  <div className="mt-3">
                    <label className="block text-xs text-themed-dim mb-1.5">
                      Rate tiers above thresholds (optional), e.g. $2 up to
                      500K views, then $1.50 above
                    </label>
                    <div className="flex flex-col gap-2">
                      {paymentSettings.cpmTiers.map((tier, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <Input
                            type="number"
                            min={0}
                            placeholder="Views threshold"
                            aria-label="CPM tier views threshold"
                            value={tier.views || ""}
                            onChange={(e) =>
                              updateCpmTier(
                                i,
                                "views",
                                parseInt(e.target.value) || 0,
                              )
                            }
                            className="flex-1"
                          />
                          <Input
                            type="number"
                            min={0}
                            step={0.01}
                            placeholder="Rate above threshold ($)"
                            aria-label="CPM tier rate per unit"
                            value={tier.ratePerUnit || ""}
                            onChange={(e) =>
                              updateCpmTier(
                                i,
                                "ratePerUnit",
                                parseFloat(e.target.value) || 0,
                              )
                            }
                            className="flex-1"
                          />
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            onClick={() => removeCpmTier(i)}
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
                        onClick={addCpmTierRow}
                        className="self-start"
                      >
                        <Plus size={14} className="mr-1" />
                        Add CPM Tier
                      </Button>
                    </div>
                  </div>

                  {/* CPM mode: add on top of base pay vs replace it */}
                  <div className="mt-4">
                    <label className="block text-xs text-themed-dim mb-1.5">
                      How CPM combines with base pay
                    </label>
                    <div
                      className="flex flex-wrap gap-2"
                      role="group"
                      aria-label="CPM mode"
                    >
                      {(
                        [
                          ["ADD", "Adds to base pay"],
                          ["REPLACE", "Replaces base pay, creator gets the higher"],
                        ] as const
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => updateSettingsField("cpmMode", value)}
                          aria-pressed={paymentSettings.cpmMode === value}
                          className={`text-xs px-3 py-1.5 rounded-lg border transition-colors ${
                            paymentSettings.cpmMode === value
                              ? "border-sky-500/60 bg-sky-500/15 text-sky-600 dark:text-sky-300 font-medium"
                              : "border-themed text-themed-muted hover:text-themed"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* CPM starting floor */}
                  <div className="mt-3">
                    <label className="block text-xs text-themed-dim mb-1.5">
                      CPM starts counting after this many views (0 or empty =
                      from the first view)
                    </label>
                    <Input
                      type="number"
                      min={0}
                      value={paymentSettings.cpmMinViews ?? ""}
                      placeholder="e.g. 10000"
                      aria-label="CPM starts counting after views"
                      onChange={(e) =>
                        updateSettingsField(
                          "cpmMinViews",
                          e.target.value === ""
                            ? null
                            : Math.max(0, parseInt(e.target.value, 10) || 0),
                        )
                      }
                    />
                  </div>
                </div>
                )}

                {(bonusType === "VIEW_BONUSES" || bonusType === "BOTH") && (
                <>
                <div className="border-t border-themed pt-4">
                  <label className="block text-sm font-medium text-themed-muted mb-2">
                    View Bonus Mode
                  </label>
                  <div className="flex flex-wrap gap-3">
                    {(["REPLACE", "ADD"] as const).map((mode) => (
                      <label
                        key={mode}
                        className="flex items-center gap-2 cursor-pointer"
                      >
                        <input
                          type="radio"
                          name="viewBonusMode"
                          value={mode}
                          checked={paymentSettings.viewBonusMode === mode}
                          onChange={() =>
                            updateSettingsField("viewBonusMode", mode)
                          }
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
                </div>

                <div>
                  <label className="block text-sm font-medium text-themed-muted mb-2">
                    View Bonus Tiers
                  </label>
                  <div className="flex flex-col gap-2">
                    {paymentSettings.viewBonuses.map((vb, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={0}
                          placeholder="Views threshold"
                          value={vb.views || ""}
                          onChange={(e) =>
                            updateBonus(
                              i,
                              "views",
                              parseInt(e.target.value) || 0,
                            )
                          }
                          className="flex-1"
                        />
                        <Input
                          type="number"
                          min={0}
                          step={0.01}
                          placeholder="Bonus ($)"
                          value={vb.bonus || ""}
                          onChange={(e) =>
                            updateBonus(
                              i,
                              "bonus",
                              parseFloat(e.target.value) || 0,
                            )
                          }
                          className="flex-1"
                        />
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          onClick={() => removeBonus(i)}
                          aria-label="Remove tier"
                        >
                          <Trash2 size={16} className="text-red-400" />
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={addBonusRow}
                      className="self-start"
                    >
                      <Plus size={14} className="mr-1" />
                      Add Tier
                    </Button>
                  </div>
                </div>
                </>
                )}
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

      {/* Tab navigation */}
      <div className="border-b border-themed">
        <div className="flex gap-6">
          <button
            onClick={() => setActiveTab("cycles")}
            className={`pb-3 text-sm font-medium transition-colors ${
              activeTab === "cycles"
                ? "text-themed border-b-2 border-blue-500 -mb-px"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            Pay Cycles
          </button>
          <button
            onClick={() => setActiveTab("payments")}
            className={`pb-3 text-sm font-medium transition-colors ${
              activeTab === "payments"
                ? "text-themed border-b-2 border-blue-500 -mb-px"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            Payments
          </button>
        </div>
      </div>

      {/* Tab content */}
      {activeTab === "cycles" ? (
        <motion.div
          key="cycles"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, ease: "easeOut" }}
          className="space-y-6"
        >
          {/* Campaign filter */}
          {campaigns.length > 1 && (
            <div className="flex items-center gap-2">
              <select
                value={campaignFilter}
                onChange={(e) => setCampaignFilter(e.target.value)}
                className="glass-input px-4 py-2 text-sm rounded-xl"
              >
                <option value="">All Campaigns</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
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
              {payCycles.map((cycle) => (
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
                          {cycle.campaign.name}
                        </p>
                        <p className="text-xs text-themed-muted">
                          {format(new Date(cycle.periodStart), "MMM d")} to{" "}
                          {format(new Date(cycle.periodEnd), "MMM d, yyyy")}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      {cycleStatusBadge(cycle.status)}
                      <div className="text-right">
                        <span className="text-sm font-semibold text-themed">
                          {fmtMoneyShort(cycle.totalAmount)}
                        </span>
                        {cycle.totalOwed > 0 &&
                          cycle.totalOwed < cycle.totalAmount && (
                            <p className="text-[11px] text-amber-500 leading-tight">
                              {fmtMoneyShort(cycle.totalOwed)} owed
                            </p>
                          )}
                      </div>
                      <span className="flex items-center gap-1 text-xs text-themed-muted">
                        <Users className="w-3 h-3" />
                        {cycle.entries.length}
                      </span>
                      {expandedId === cycle.id ? (
                        <ChevronUp className="w-4 h-4 text-themed-dim" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-themed-dim" />
                      )}
                    </div>
                  </button>

                  <AnimatePresence>
                    {expandedId === cycle.id && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        className="overflow-hidden border-t border-themed"
                      >
                        {cycle.entries.length > 0 ? (
                          <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                              <thead>
                                <tr className="border-b border-themed text-xs font-medium text-themed-dim uppercase tracking-wide">
                                  <th className="text-left px-4 py-3">Creator</th>
                                  <th className="text-right px-4 py-3">Videos</th>
                                  <th className="text-right px-4 py-3">Views</th>
                                  <th className="text-right px-4 py-3">Base</th>
                                  <th className="text-right px-4 py-3">CPM</th>
                                  <th className="text-right px-4 py-3">Bonus</th>
                                  <th className="text-right px-4 py-3">Total</th>
                                  <th className="text-right px-4 py-3">Payout</th>
                                </tr>
                              </thead>
                              <tbody>
                                {cycle.entries.map((entry) => (
                                  <tr
                                    key={entry.id}
                                    className="border-b border-themed last:border-0"
                                  >
                                    <td className="px-4 py-3">
                                      <div className="flex items-center gap-2">
                                        {entry.creator.image ? (
                                          // eslint-disable-next-line @next/next/no-img-element
                                          <img
                                            src={entry.creator.image}
                                            alt=""
                                            className="w-6 h-6 rounded-full object-cover"
                                          />
                                        ) : (
                                          <div className="w-6 h-6 rounded-full surface-secondary flex items-center justify-center text-[10px] font-bold text-themed-muted">
                                            {(entry.creator.name ?? "?")[0]?.toUpperCase()}
                                          </div>
                                        )}
                                        <span className="text-themed">
                                          {entry.creator.name ?? "Unknown"}
                                        </span>
                                      </div>
                                    </td>
                                    <td className="px-4 py-3 text-right text-themed-muted">
                                      {entry.videoCount}
                                    </td>
                                    <td className="px-4 py-3 text-right text-themed">
                                      {fmtViews(entry.totalViews)}
                                    </td>
                                    <td className="px-4 py-3 text-right text-themed-muted">
                                      {fmtMoneyShort(entry.basePay)}
                                    </td>
                                    <td className="px-4 py-3 text-right text-sky-400">
                                      {fmtMoneyShort(entry.cpmPay ?? 0)}
                                    </td>
                                    <td className="px-4 py-3 text-right text-emerald-400">
                                      {fmtMoneyShort(entry.bonusPay)}
                                    </td>
                                    <td className="px-4 py-3 text-right font-semibold text-themed">
                                      {fmtMoneyShort(entry.totalPay)}
                                    </td>
                                    <td className="px-4 py-3 text-right">
                                      <span className="inline-flex">
                                        {payoutStatusBadge(entry.payoutStatus)}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <div className="px-5 py-6 text-center text-themed-muted text-sm">
                            No entries yet. Close this cycle to calculate payouts.
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-themed">
                          {cycle.status === "OPEN" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => handleCloseCycle(cycle.id)}
                              isLoading={closingId === cycle.id}
                            >
                              <Lock className="w-3.5 h-3.5 mr-1.5" />
                              Close Cycle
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
                      </motion.div>
                    )}
                  </AnimatePresence>
                </GlassCard>
              ))}
            </div>
          )}

          {/* Creator roster — every program creator with their payout for one
              selected cycle; expanding a row shows that cycle's videos with
              the shared matching panel. Mounted even with ZERO cycles — the
              component explains what unlocks it (Bugbot: a page-level
              length gate made that empty state unreachable). */}
          {!cyclesLoading && <PaymentsCreatorRoster cycles={payCycles} />}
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
              <AlertOctagon className="mx-auto h-12 w-12 text-red-400 mb-4" />
              <h2 className="text-xl font-semibold mb-2 text-themed">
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
              <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                <DollarSign className="text-blue-500 dark:text-blue-400 h-5 w-5" />
                <h2 className="text-base font-semibold text-themed">
                  All Payments
                </h2>
                <Badge variant="glass" className="ml-auto">
                  {payments.length} payment{payments.length !== 1 ? "s" : ""}
                </Badge>
              </div>

              {payments.length === 0 ? (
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
                          Campaign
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
                      {payments.map((payment) => {
                        const MethodIcon = getMethodIcon(payment.method);
                        const isActionLoading = actionLoadingId === payment.id;

                        return (
                          <tr
                            key={payment.id}
                            className="border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                          >
                            <td className="px-4 py-3 text-sm">
                              <span className="font-medium text-themed">
                                {payment.creator.name ?? payment.creator.email}
                              </span>
                              {payment.note && (
                                <p
                                  className="text-xs text-themed-dim truncate max-w-[220px]"
                                  title={payment.note}
                                >
                                  {payment.note}
                                </p>
                              )}
                            </td>
                            <td className="px-4 py-3 text-sm text-themed-muted">
                              {payment.campaign.name}
                            </td>
                            <td className="px-4 py-3 text-sm">
                              <span className="font-semibold text-themed tabular-nums">
                                {formatCurrency(payment.amount, payment.currency)}
                              </span>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2 text-themed-muted">
                                <MethodIcon className="h-4 w-4" />
                                <span className="text-sm">
                                  {payment.provider ?? payment.method}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <Badge
                                variant={getStatusBadgeVariant(payment.status)}
                              >
                                {payment.status}
                              </Badge>
                            </td>
                            <td className="px-4 py-3 text-sm text-themed-muted">
                              {format(new Date(payment.createdAt), "MMM d, yyyy")}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                {payment.status === "PENDING" && (
                                  <Button
                                    variant="secondary"
                                    size="sm"
                                    isLoading={isActionLoading}
                                    onClick={() => handleApprove(payment.id)}
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                                    Approve
                                  </Button>
                                )}
                                {(payment.status === "PENDING" ||
                                  payment.status === "APPROVED" ||
                                  payment.status === "FAILED") && (
                                  <Button
                                    variant="primary"
                                    size="sm"
                                    onClick={() => setPayNowTarget(payment)}
                                    disabled={disabledReason(payment) !== null}
                                    title={disabledReason(payment) ?? undefined}
                                  >
                                    <Send className="h-3 w-3 mr-1" />
                                    Pay Now
                                  </Button>
                                )}
                                {payment.status === "APPROVED" && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    isLoading={isActionLoading}
                                    onClick={() => handleMarkSent(payment.id)}
                                    title="Mark as sent without running a payout"
                                  >
                                    Mark Sent
                                  </Button>
                                )}
                                {(payment.status === "SENT" ||
                                  payment.status === "CONFIRMED") && (
                                  <span className="text-xs text-emerald-500 dark:text-emerald-400 font-medium">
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
              Campaign
            </label>
            <select
              value={newCampaignId}
              onChange={(e) => setNewCampaignId(e.target.value)}
              className="glass-input w-full px-4 py-2.5 text-sm rounded-xl"
            >
              <option value="">Select campaign...</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {showAutoCycleHelper && (
              <p className="mt-1.5 text-xs text-themed-dim">
                Cycles are created automatically for this campaign; manual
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
              <Input
                type="date"
                value={newStart}
                onChange={(e) => handleNewStartChange(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-themed-muted mb-1.5">
                End Date
              </label>
              <Input
                type="date"
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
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

      {/* Pay Now Modal */}
      <PayNowModal
        payment={payNowTarget}
        onClose={() => setPayNowTarget(null)}
        onPaid={() => {
          fetchPayments();
        }}
      />
    </div>
  );
}
