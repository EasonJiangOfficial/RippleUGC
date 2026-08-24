"use client";

/**
 * Tri-bucket balance header (spec §4.2): Available / Pending / Reserved, each
 * with a plain-language explainer so a brand who has never seen an escrow
 * ledger understands what the number means without reading docs.
 */

import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Wallet, Clock3, Lock, Snowflake } from "lucide-react";
import { formatCents, type EscrowAccountStatus } from "@/components/brand/EscrowTypes";

interface BucketDef {
  key: "available" | "pending" | "reserved";
  label: string;
  explainer: string;
  icon: typeof Wallet;
  accent: string;
}

const BUCKETS: BucketDef[] = [
  {
    key: "available",
    label: "Available",
    explainer: "Ready to fund payouts right now — top up here anytime.",
    icon: Wallet,
    accent: "text-[var(--color-success)]",
  },
  {
    key: "pending",
    label: "Pending",
    explainer: "ACH deposits still settling (1–3 business days). Not spendable yet.",
    icon: Clock3,
    accent: "text-[var(--color-warning)]",
  },
  {
    key: "reserved",
    label: "Reserved",
    explainer: "Already earmarked for a closed pay cycle — paying out to creators.",
    icon: Lock,
    accent: "text-[var(--color-primary)]",
  },
];

export interface EscrowBalanceHeaderProps {
  availableCents: number;
  pendingCents: number;
  reservedCents: number;
  currency: string;
  status: EscrowAccountStatus;
  lifetimeDepositedCents: number;
  lifetimePaidOutCents: number;
}

export function EscrowBalanceHeader({
  availableCents,
  pendingCents,
  reservedCents,
  currency,
  status,
  lifetimeDepositedCents,
  lifetimePaidOutCents,
}: EscrowBalanceHeaderProps) {
  const values: Record<BucketDef["key"], number> = {
    available: availableCents,
    pending: pendingCents,
    reserved: reservedCents,
  };

  return (
    <div className="space-y-4">
      {status === "FROZEN" && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-4 py-3 text-sm"
        >
          <Snowflake className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-danger)]" />
          <div className="flex-1">
            <p className="font-medium text-themed">
              Your balance is frozen pending review.
            </p>
            <p className="mt-0.5 text-themed-muted">
              Deposits and payouts are paused. Contact support if this
              persists.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {BUCKETS.map((bucket) => {
          const Icon = bucket.icon;
          return (
            <GlassCard key={bucket.key} className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-themed-muted">
                  {bucket.label}
                </span>
                <Icon className={`h-4 w-4 ${bucket.accent}`} />
              </div>
              <p className="text-2xl font-bold tracking-tight text-themed">
                {formatCents(values[bucket.key], currency)}
              </p>
              <p className="text-xs text-themed-dim leading-relaxed">
                {bucket.explainer}
              </p>
            </GlassCard>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-themed-dim px-1">
        <span>
          Lifetime deposited:{" "}
          <span className="text-themed-muted font-medium">
            {formatCents(lifetimeDepositedCents, currency)}
          </span>
        </span>
        <span>
          Lifetime paid out:{" "}
          <span className="text-themed-muted font-medium">
            {formatCents(lifetimePaidOutCents, currency)}
          </span>
        </span>
        <Badge variant={status === "ACTIVE" ? "success" : "error"}>
          {status === "ACTIVE" ? "Active" : "Frozen"}
        </Badge>
      </div>
    </div>
  );
}
