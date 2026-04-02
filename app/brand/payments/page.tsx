"use client";

import { useEffect, useState, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { motion } from "framer-motion";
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
} from "lucide-react";
import dayjs from "dayjs";

// ─── Types ──────────────────────────────────────────────────────────────────

interface PaymentRecord {
  id: string;
  brandId: string;
  creatorId: string;
  campaignId: string;
  amount: number;
  currency: string;
  method: string;
  status: string;
  referenceId: string | null;
  approvedAt: string | null;
  sentAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  creator: { id: string; name: string | null; email: string };
  campaign: { id: string; name: string };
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

type PaymentStatus = "PENDING" | "APPROVED" | "SENT" | "CONFIRMED" | "FAILED";

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatCurrency(amount: number, currency: string = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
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

// ─── Summary Card ───────────────────────────────────────────────────────────

function SummaryCard({
  title,
  amount,
  icon: Icon,
  gradient,
  iconBg,
  iconColor,
  index,
}: {
  title: string;
  amount: number;
  icon: React.ComponentType<{ className?: string }>;
  gradient: string;
  iconBg: string;
  iconColor: string;
  index: number;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.05 }}
    >
      <GlassCard
        className={`flex items-center gap-4 p-5 bg-gradient-to-br ${gradient}`}
      >
        <div className={`rounded-xl p-3 border ${iconBg} ${iconColor}`}>
          <Icon className="h-6 w-6" />
        </div>
        <div>
          <p className="text-sm font-medium text-themed-muted">{title}</p>
          <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed">
            {formatCurrency(amount)}
          </p>
        </div>
      </GlassCard>
    </motion.div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function BrandPaymentsPage() {
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [summary, setSummary] = useState<PaymentSummary>({
    totalPaid: 0,
    totalPending: 0,
    totalFailed: 0,
  });
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  const fetchPayments = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/brand/payments");
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: PaymentsResponse = await res.json();
      setPayments(json.payments);
      setSummary(json.summary);
      setError("");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to load payments";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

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
      setError(message);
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
      setError(message);
    } finally {
      setActionLoadingId(null);
    }
  };

  // ── Error State ─────────────────────────────────────────────────────────

  if (error && payments.length === 0) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <GlassCard className="max-w-md text-center">
          <AlertOctagon className="mx-auto h-12 w-12 text-red-400 mb-4" />
          <h2 className="text-xl font-semibold mb-2 text-themed">
            Error Loading Payments
          </h2>
          <p className="text-themed-muted mb-4">{error}</p>
          <Button variant="secondary" size="sm" onClick={fetchPayments}>
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </GlassCard>
      </div>
    );
  }

  // ── Loading State ───────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const summaryCards = [
    {
      title: "Total Paid",
      amount: summary.totalPaid,
      icon: CheckCircle2,
      gradient: "from-emerald-500/20 to-emerald-600/10",
      iconBg: "bg-emerald-500/10 border-emerald-500/20",
      iconColor: "text-emerald-500 dark:text-emerald-400",
    },
    {
      title: "Pending",
      amount: summary.totalPending,
      icon: Clock,
      gradient: "from-amber-500/20 to-amber-600/10",
      iconBg: "bg-amber-500/10 border-amber-500/20",
      iconColor: "text-amber-500 dark:text-amber-400",
    },
    {
      title: "Failed",
      amount: summary.totalFailed,
      icon: AlertOctagon,
      gradient: "from-red-500/20 to-red-600/10",
      iconBg: "bg-red-500/10 border-red-500/20",
      iconColor: "text-red-500 dark:text-red-400",
    },
  ];

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">
            Payments
          </h1>
          <p className="mt-2 text-themed-muted">
            Manage and track all creator payments
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          onClick={fetchPayments}
        >
          <RefreshCw className="h-4 w-4 mr-2" />
          Refresh
        </Button>
      </div>

      {/* Inline error banner (non-blocking) */}
      {error && payments.length > 0 && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {summaryCards.map((card, i) => (
          <SummaryCard key={card.title} {...card} index={i} />
        ))}
      </div>

      {/* Payments Table */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <DollarSign className="text-blue-500 dark:text-blue-400 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">
              All Payments
            </h2>
            <Badge variant="glass" className="ml-auto">
              {payments.length} payment{payments.length !== 1 ? "s" : ""}
            </Badge>
          </div>

          {payments.length === 0 ? (
            <p className="text-themed-muted text-center py-8">
              No payments yet. Create a payment to get started.
            </p>
          ) : (
            <div className="overflow-x-auto -mx-6">
              <table className="w-full min-w-[900px]">
                <thead>
                  <tr className="text-left text-xs font-semibold text-themed-dim uppercase tracking-wider">
                    <th className="px-6 py-3">Creator</th>
                    <th className="px-6 py-3">Campaign</th>
                    <th className="px-6 py-3">Amount</th>
                    <th className="px-6 py-3">Method</th>
                    <th className="px-6 py-3">Status</th>
                    <th className="px-6 py-3">Date</th>
                    <th className="px-6 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-themed">
                  {payments.map((payment) => {
                    const MethodIcon = getMethodIcon(payment.method);
                    const isActionLoading = actionLoadingId === payment.id;

                    return (
                      <tr
                        key={payment.id}
                        className="hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors"
                      >
                        {/* Creator */}
                        <td className="px-6 py-4">
                          <span className="font-medium text-themed">
                            {payment.creator.name ?? payment.creator.email}
                          </span>
                        </td>

                        {/* Campaign */}
                        <td className="px-6 py-4 text-themed-muted">
                          {payment.campaign.name}
                        </td>

                        {/* Amount */}
                        <td className="px-6 py-4">
                          <span className="font-semibold text-themed">
                            {formatCurrency(payment.amount, payment.currency)}
                          </span>
                        </td>

                        {/* Method */}
                        <td className="px-6 py-4">
                          <div className="flex items-center gap-2 text-themed-muted">
                            <MethodIcon className="h-4 w-4" />
                            <span className="text-sm">{payment.method}</span>
                          </div>
                        </td>

                        {/* Status */}
                        <td className="px-6 py-4">
                          <Badge
                            variant={getStatusBadgeVariant(payment.status)}
                          >
                            {payment.status}
                          </Badge>
                        </td>

                        {/* Date */}
                        <td className="px-6 py-4 text-sm text-themed-muted">
                          {dayjs(payment.createdAt).format("MMM D, YYYY")}
                        </td>

                        {/* Actions */}
                        <td className="px-6 py-4">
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
                            {payment.status === "APPROVED" && (
                              <Button
                                variant="primary"
                                size="sm"
                                isLoading={isActionLoading}
                                onClick={() => handleMarkSent(payment.id)}
                              >
                                <Send className="h-3.5 w-3.5 mr-1.5" />
                                Mark Sent
                              </Button>
                            )}
                            {(payment.status === "SENT" ||
                              payment.status === "CONFIRMED") && (
                              <span className="text-xs text-emerald-500 dark:text-emerald-400 font-medium">
                                Complete
                              </span>
                            )}
                            {payment.status === "FAILED" && (
                              <span className="text-xs text-red-500 dark:text-red-400 font-medium">
                                Failed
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
      </motion.div>
    </div>
  );
}
