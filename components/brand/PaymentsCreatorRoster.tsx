"use client";

/**
 * Payments-page creator roster — every creator in the brand's program, one
 * collapsible row each, embedded inside ONE expanded pay cycle.
 *
 * Collapsed row: avatar, name, per-platform handle chips, and the creator's
 * owed TOTAL for the cycle (rows arrive sorted payout desc, then
 * name, from GET /api/brand/pay-cycles/[id]/roster).
 *
 * Expanding a row lazily mounts the SHARED matching/videos panel
 * (ManualMatchPanel, inline variant) against the brand matching family with
 * the cycle's postedAt window — so the brand sees only that cycle's videos,
 * with the full matching controls, the canonical payout chip per
 * video/group, and the brand-only Mark Irrelevant, exactly as on the
 * creator detail page. Nothing is fetched for a row until it is expanded.
 *
 * Reconciliation semantics (mirrors the roster route):
 *  - OPEN cycle: totals are live canonical numbers for the cycle window.
 *  - CLOSED/PAID cycle: totals are the FROZEN PayCycleEntry amounts (what
 *    the cycle actually pays); the per-video list below stays live and is
 *    labeled accordingly.
 *
 * Changing the parent cycle refreshes the roster; expanding a creator mounts
 * the panel with that cycle's window.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import {
  ChevronDown,
  ChevronUp,
  Instagram,
  Landmark,
  RefreshCw,
  Users,
} from "lucide-react";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { ManualMatchPanel } from "@/components/campaigns/ManualMatchPanel";
import { brandMatchPanelEndpoints } from "@/components/brand/BrandVideoMatchingSection";

// ─── Types ──────────────────────────────────────────────────────────────────

/** The slice of the page's PayCycleData the roster needs. */
export interface RosterCycleOption {
  id: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  campaign: { name?: string };
}

type RosterPayoutStatus = "PAID" | "PENDING" | "APPROVED" | "FAILED" | "UNPAID";

/**
 * Stripe Connect payout-pipeline chip status (lib/stripe/payout-roster-status).
 * Only present on the roster response when STRIPE_CONNECT_ENABLED is on — the
 * field is omitted with the flag off, so the chip never renders until then.
 */
type ConnectChipStatus =
  | "needs_onboarding"
  | "funding_pending"
  | "funded"
  | "transfer_sent"
  | "paid_to_bank"
  | "failed";

interface RosterCreator {
  id: string;
  name: string | null;
  image: string | null;
  accounts: { platform: string; username: string | null }[];
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  cpmPay: number;
  totalPay: number;
  payoutStatus: RosterPayoutStatus;
  hasEntry: boolean;
  /** Stripe Connect chip — undefined when the feature flag is off. */
  connectStatus?: ConnectChipStatus;
}

interface RosterResponse {
  cycle: { id: string };
  mode: "live" | "frozen";
  creators: RosterCreator[];
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function payoutBadge(status: RosterPayoutStatus) {
  const map: Record<RosterPayoutStatus, { variant: BadgeProps["variant"]; label: string }> = {
    PAID: { variant: "success", label: "Paid" },
    PENDING: { variant: "warning", label: "Pending" },
    APPROVED: { variant: "default", label: "Approved" },
    FAILED: { variant: "error", label: "Failed" },
    UNPAID: { variant: "glass", label: "Unpaid" },
  };
  const { variant, label } = map[status];
  return <Badge variant={variant}>{label}</Badge>;
}

/**
 * Stripe Connect payout-pipeline chip. Renders only when the roster row
 * carries a `connectStatus` (i.e. STRIPE_CONNECT_ENABLED on the server). It is
 * ADDITIVE to the existing payout badge and does not touch the owed amount.
 */
function connectChip(status: ConnectChipStatus) {
  const map: Record<
    ConnectChipStatus,
    { variant: BadgeProps["variant"]; label: string }
  > = {
    needs_onboarding: { variant: "glass", label: "Needs onboarding" },
    funding_pending: { variant: "warning", label: "Funding pending" },
    funded: { variant: "default", label: "Funded" },
    transfer_sent: { variant: "default", label: "Transfer sent" },
    paid_to_bank: { variant: "success", label: "Paid to bank" },
    failed: { variant: "error", label: "Payout failed" },
  };
  const { variant, label } = map[status];
  return (
    <Badge variant={variant} className="gap-1">
      <Landmark className="h-3 w-3" />
      {label}
    </Badge>
  );
}

function PlatformChipIcon({ platform }: { platform: string }) {
  const p = platform.toUpperCase();
  const cls = "w-2.5 h-2.5 shrink-0";
  if (p === "INSTAGRAM") return <Instagram className={`${cls} text-pink-500`} />;
  if (p === "YOUTUBE") return <YouTubeIcon className={cls} />;
  if (p === "FACEBOOK") return <FacebookIcon className={`${cls} text-[#1877F2]`} />;
  return <TikTokIcon className={cls} />;
}

function cycleOptionLabel(cycle: RosterCycleOption): string {
  return `${format(new Date(cycle.periodStart), "MMM d")} to ${format(
    new Date(cycle.periodEnd),
    "MMM d, yyyy",
  )}`;
}

// ─── Component ──────────────────────────────────────────────────────────────

interface PaymentsCreatorRosterProps {
  /** The expanded pay cycle that owns this roster. */
  cycle: RosterCycleOption;
}

export function PaymentsCreatorRoster({ cycle }: PaymentsCreatorRosterProps) {
  const { readOnly } = useImpersonation();
  const [roster, setRoster] = useState<RosterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    setRoster(null);
    setError("");
    setExpandedId(null);
  }, [cycle.id]);

  // Monotonic request id: rapid cycle switches fire overlapping fetches, and
  // a slower EARLIER response must never overwrite the newer cycle's roster.
  const fetchSeq = useRef(0);
  const fetchRoster = useCallback(
    async (silent = false) => {
      const seq = ++fetchSeq.current;
      if (!silent) setLoading(true);
      try {
        const res = await fetch(
          `/api/brand/pay-cycles/${encodeURIComponent(cycle.id)}/roster`,
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(
            typeof body.error === "string" ? body.error : "Request failed",
          );
        }
        const data: RosterResponse = await res.json();
        if (seq !== fetchSeq.current) return; // a newer fetch superseded this one
        setRoster(data);
        setError("");
      } catch (err) {
        if (seq !== fetchSeq.current) return;
        setError(
          err instanceof Error ? err.message : "Failed to load creators",
        );
      } finally {
        if (!silent && seq === fetchSeq.current) setLoading(false);
      }
    },
    [cycle.id],
  );

  useEffect(() => {
    void fetchRoster();
  }, [fetchRoster]);

  // After any match/unmatch/irrelevant change inside an expanded panel,
  // refresh the roster totals silently (live cycles reflect immediately;
  // frozen totals are unaffected by design).
  const handlePanelChanged = useCallback(() => {
    void fetchRoster(true);
  }, [fetchRoster]);

  const frozen = roster?.mode === "frozen";

  return (
    <div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between px-5 py-4 border-b border-themed">
        <div className="flex items-center gap-3 min-w-0">
          <Users className="h-5 w-5 text-blue-500 dark:text-blue-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-themed">Creators</h2>
            <p className="text-xs text-themed-dim truncate">
              Owed by creator for {cycleOptionLabel(cycle)}. Expand a row for
              that creator&apos;s videos, matching, and payout details.
            </p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10 px-5">
          <Spinner size="md" />
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-8 px-5 text-center">
          <p className="text-sm text-themed-muted mb-3">{error}</p>
          <Button variant="secondary" size="sm" onClick={() => fetchRoster()}>
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
            Retry
          </Button>
        </div>
      ) : !roster || roster.creators.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-8 px-5 text-center">
          <Users className="h-8 w-8 text-themed-dim mb-2" />
          <p className="text-sm text-themed-muted">
            No creators in your program yet.
          </p>
        </div>
      ) : (
        <div className="px-5 py-3">
          <p className="text-xs text-themed-dim mb-3">
            {frozen
              ? "Amounts are locked from when this cycle closed. The video lists below are live and may differ if matches or flags changed since."
              : "Live owed totals for this open cycle. Amounts lock in when the cycle closes."}
          </p>
          {roster.creators.map((creator) => {
            const expanded = expandedId === creator.id;
            return (
              <div
                key={creator.id}
                className="border-t border-themed first:border-t-0"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpandedId(expanded ? null : creator.id)
                  }
                  aria-expanded={expanded}
                  className="w-full flex items-center justify-between gap-3 py-3 px-2 text-left rounded-lg hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {creator.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={creator.image}
                        alt=""
                        className="w-8 h-8 rounded-full object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-[11px] font-bold text-themed-muted shrink-0">
                        {(creator.name ?? "?")[0]?.toUpperCase()}
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-themed truncate">
                        {creator.name ?? "Unknown creator"}
                      </p>
                      <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                        {creator.accounts.length === 0 ? (
                          <span className="text-[11px] text-themed-dim">
                            No connected accounts
                          </span>
                        ) : (
                          creator.accounts.map((acc, i) => (
                            <span
                              key={`${acc.platform}-${acc.username ?? i}`}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-medium text-themed-muted"
                            >
                              <PlatformChipIcon platform={acc.platform} />
                              @{acc.username ?? "unknown"}
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {creator.connectStatus &&
                      connectChip(creator.connectStatus)}
                    {payoutBadge(creator.payoutStatus)}
                    <span className="text-sm font-semibold text-themed tabular-nums">
                      {fmtMoney(creator.totalPay)}
                    </span>
                    {expanded ? (
                      <ChevronUp className="w-4 h-4 text-themed-dim" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-themed-dim" />
                    )}
                  </div>
                </button>

                {expanded && (
                  <div className="px-2 pb-5 space-y-4">
                    {/* Per-cycle payout breakdown for this creator (frozen
                        entry amounts on closed cycles, live canonical
                        numbers on open ones — same source as the row total). */}
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 rounded-xl border border-themed bg-white/40 dark:bg-white/5 px-4 py-3">
                      {[
                        { label: "Videos", value: String(creator.videoCount) },
                        { label: "Views", value: fmtViews(creator.totalViews) },
                        { label: "Base", value: fmtMoney(creator.basePay) },
                        { label: "CPM", value: fmtMoney(creator.cpmPay) },
                        { label: "Bonus", value: fmtMoney(creator.bonusPay) },
                      ].map((cell) => (
                        <div key={cell.label} className="min-w-0">
                          <p className="text-[10px] uppercase tracking-wide text-themed-dim">
                            {cell.label}
                          </p>
                          <p className="text-sm font-semibold text-themed tabular-nums truncate">
                            {cell.value}
                          </p>
                        </div>
                      ))}
                    </div>
                    {frozen && !creator.hasEntry && (
                      <p className="text-xs text-themed-dim">
                        This creator had no payout entry when the cycle
                        closed.
                      </p>
                    )}

                    {/* The SHARED matching/videos panel, inline, scoped to
                        the selected cycle's window. Mounted lazily — nothing
                        is fetched until the row is expanded. */}
                    <ManualMatchPanel
                      variant="inline"
                      open
                      endpoints={brandMatchPanelEndpoints(creator.id, {
                        start: cycle.periodStart,
                        end: cycle.periodEnd,
                      })}
                      readOnly={readOnly}
                      irrelevantUrl={(postId) =>
                        `/api/brand/posts/${encodeURIComponent(postId)}/irrelevant`
                      }
                      onClose={() => setExpandedId(null)}
                      onMatched={handlePanelChanged}
                      onChanged={handlePanelChanged}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
