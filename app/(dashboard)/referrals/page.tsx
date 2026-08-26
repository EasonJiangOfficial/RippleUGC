"use client";

import { useCallback, useEffect, useState } from "react";
import { format } from "date-fns";
import {
  Copy,
  Gift,
  Link2,
  MousePointerClick,
  UserPlus,
  TrendingUp,
  DollarSign,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/StatCard";
import { Table, type TableColumn } from "@/components/ui/Table";
import { EmptyState } from "@/components/ui/EmptyState";
import { ConnectPayoutsCard } from "@/components/creator/ConnectPayoutsCard";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";

interface ReferralStats {
  clicks: number;
  signups: number;
  conversions: number;
  earningsCents: number;
  availableCents: number;
}

interface ReferralAttributionRow {
  id: string;
  referredName: string | null;
  referredEmailMasked: string | null;
  status: string;
  statusLabel: string;
  clickedAt: string;
  signedUpAt: string | null;
  convertedAt: string | null;
  commissionCents: number;
}

interface ReferralBalance {
  availableCents: number;
  pendingCents: number;
  paidCents: number;
  minWithdrawalCents: number;
  connectReady: boolean;
}

interface ReferralRewards {
  proCents: number;
  maxCents: number;
}

interface ReferralsPayload {
  referralLink: string | null;
  code: string | null;
  rewards: ReferralRewards;
  stats: ReferralStats;
  attributions: ReferralAttributionRow[];
}

function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

/**
 * V2.1 status: typographic, never a filled pill — a 7px square dot plus a
 * micro mono label in the status colour (visual spec § Components → Status).
 * The old `ui/Badge` pill is the pre-V2.1 shape and stays untouched for the
 * unit that owns that primitive.
 */
function statusColorVar(status: string): string {
  switch (status) {
    case "CONVERTED":
      return "var(--color-success)";
    case "SIGNED_UP":
      return "var(--color-warning)";
    case "INVALID":
    case "REVERSED":
      return "var(--color-danger)";
    default:
      return "var(--glass-text-muted)";
  }
}

function StatusMark({ status, label }: { status: string; label: string }) {
  const color = statusColorVar(status);
  return (
    <span
      className="inline-flex items-center gap-[7px] whitespace-nowrap font-mono text-micro uppercase"
      style={{ color }}
    >
      <i
        aria-hidden="true"
        className="h-[7px] w-[7px] shrink-0"
        style={{ background: color }}
      />
      {label}
    </span>
  );
}

const LABEL_CLASS = "font-mono text-micro uppercase text-themed-muted";

export default function ReferralsPage() {
  const toast = useToast();
  const [data, setData] = useState<ReferralsPayload | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isCopying, setIsCopying] = useState(false);
  const [balance, setBalance] = useState<ReferralBalance | null>(null);
  const [isWithdrawing, setIsWithdrawing] = useState(false);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/creator/referrals");
      if (!res.ok) {
        setData(null);
        return;
      }
      const json = await safeJson<ReferralsPayload>(res);
      if (json === null) {
        setData(null);
        return;
      }
      setData(json);

      const balanceRes = await fetch("/api/creator/referrals/balance");
      if (balanceRes.ok) {
        setBalance(await safeJson<ReferralBalance>(balanceRes));
      } else {
        setBalance(null);
      }
    } catch {
      setData(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);


  const withdraw = useCallback(async () => {
    if (isWithdrawing) return;
    setIsWithdrawing(true);
    try {
      const res = await fetch("/api/creator/referrals/withdraw", {
        method: "POST",
      });
      const json = (await res.json()) as { error?: string; amountCents?: number };
      if (!res.ok) {
        toast.error(json.error ?? "Withdrawal failed");
        return;
      }
      toast.success(
        json.amountCents != null
          ? `Withdrawal started (${formatUsd(json.amountCents)})`
          : "Withdrawal started",
      );
      await load();
    } catch {
      toast.error("Withdrawal failed");
    } finally {
      setIsWithdrawing(false);
    }
  }, [isWithdrawing, load, toast]);

  const copyLink = useCallback(async () => {
    if (!data?.referralLink || isCopying) return;
    setIsCopying(true);
    try {
      await navigator.clipboard.writeText(data.referralLink);
      toast.success("Referral link copied");
    } catch {
      toast.error("Could not copy link");
    } finally {
      setIsCopying(false);
    }
  }, [data?.referralLink, isCopying, toast]);

  if (isLoading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="surface-card p-8 text-center">
        <p className="text-themed-muted">Referrals are not available right now.</p>
      </div>
    );
  }

  const canWithdraw =
    balance != null &&
    balance.connectReady &&
    balance.availableCents >= balance.minWithdrawalCents;

  const displayName = (row: ReferralAttributionRow) =>
    row.referredName ?? row.referredEmailMasked ?? "Anonymous visitor";

  const columns: TableColumn<ReferralAttributionRow>[] = [
    {
      key: "referred",
      header: "Referred",
      render: (row) => (
        <>
          <p className="font-medium text-themed">{displayName(row)}</p>
          {row.referredEmailMasked ? (
            <p className="font-mono text-mono-data text-themed-dim">
              {row.referredEmailMasked}
            </p>
          ) : null}
        </>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <StatusMark status={row.status} label={row.statusLabel} />,
    },
    {
      key: "clicked",
      header: "Clicked",
      className: "whitespace-nowrap font-mono text-mono-data text-themed-muted",
      render: (row) => format(new Date(row.clickedAt), "MMM d, yyyy"),
    },
    {
      key: "signedUp",
      header: "Signed up",
      className: "whitespace-nowrap font-mono text-mono-data text-themed-muted",
      render: (row) =>
        row.signedUpAt ? format(new Date(row.signedUpAt), "MMM d, yyyy") : "—",
    },
    {
      key: "converted",
      header: "Converted",
      className: "whitespace-nowrap font-mono text-mono-data text-themed-muted",
      render: (row) =>
        row.convertedAt ? format(new Date(row.convertedAt), "MMM d, yyyy") : "—",
    },
    {
      key: "earned",
      header: "Earned",
      align: "right",
      className: "font-mono text-mono-data font-medium tabular-nums text-themed",
      render: (row) =>
        row.commissionCents > 0 ? formatUsd(row.commissionCents) : "—",
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        icon={Gift}
        title="Referrals"
        description={
          <>
            Share your link and earn when referred creators subscribe.
            {data.rewards ? (
              <>
                {" "}
                You earn{" "}
                <span className="font-mono tabular-nums text-themed">
                  {formatUsd(data.rewards.proCents)}
                </span>{" "}
                for Pro and{" "}
                <span className="font-mono tabular-nums text-themed">
                  {formatUsd(data.rewards.maxCents)}
                </span>{" "}
                for Max.
              </>
            ) : null}
          </>
        }
      />

      <div className="surface-card p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1">
            <p className={LABEL_CLASS}>Your referral link</p>
            <div className="mt-2 flex items-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2.5">
              <Link2 className="h-4 w-4 shrink-0 text-themed-dim" />
              <span className="truncate font-mono text-mono-data text-themed">
                {data.referralLink ?? "—"}
              </span>
            </div>
            {data.code ? (
              <p className="mt-2 text-body-sm text-themed-dim">
                Code: <span className="font-mono text-themed">{data.code}</span>
              </p>
            ) : null}
          </div>
          <Button
            variant="primary"
            size="sm"
            onClick={copyLink}
            isLoading={isCopying}
            disabled={!data.referralLink}
            className="shrink-0"
          >
            <Copy className="h-4 w-4 mr-1.5" />
            Copy link
          </Button>
        </div>
      </div>

      {data.rewards ? (
        <div className="surface-card p-5">
          <p className={LABEL_CLASS}>Your rewards</p>
          <p className="mt-2 text-body text-themed-muted">
            When a referred creator completes their trial and subscribes, you
            earn:
          </p>
          <ul className="mt-4 grid gap-3 sm:grid-cols-2">
            <li className="border border-[var(--hairline)] bg-[var(--surface-secondary)] px-4 py-3">
              <p className={LABEL_CLASS}>Pro subscription</p>
              <p className="mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums text-themed">
                {formatUsd(data.rewards.proCents)}
              </p>
            </li>
            {/* The one Klein-tinted tile: Max is the accented tier. Accent =
                selection/emphasis, spent once here (spec § "one accent"). */}
            <li className="border border-[var(--color-primary)] bg-[var(--sel)] px-4 py-3">
              <p className="font-mono text-micro uppercase text-[var(--color-primary)]">
                Max subscription
              </p>
              <p className="mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums text-themed">
                {formatUsd(data.rewards.maxCents)}
              </p>
            </li>
          </ul>
          <p className="mt-3 text-body-sm text-themed-dim">
            Referred creators also receive your referral discount on their first
            paid month at checkout.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="Clicks"
          value={String(data.stats.clicks)}
          icon={MousePointerClick}
        />
        <StatCard
          label="Sign-ups"
          value={String(data.stats.signups)}
          icon={UserPlus}
        />
        <StatCard
          label="Conversions"
          value={String(data.stats.conversions)}
          icon={TrendingUp}
        />
        <StatCard
          label="Total earnings"
          value={formatUsd(data.stats.earningsCents)}
          icon={DollarSign}
        />
        <StatCard
          label="Available"
          value={formatUsd(data.stats.availableCents)}
          icon={Wallet}
          sub="Ready to withdraw"
        />
      </div>


      {balance ? (
        <div className="surface-card p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className={LABEL_CLASS}>Withdraw earnings</p>
              <p className="mt-2 text-body text-themed-muted">
                {balance.pendingCents > 0
                  ? `${formatUsd(balance.pendingCents)} pending · ${formatUsd(balance.paidCents)} paid out`
                  : balance.paidCents > 0
                    ? `${formatUsd(balance.paidCents)} paid out to date`
                    : `Minimum withdrawal ${formatUsd(balance.minWithdrawalCents)}`}
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={withdraw}
              isLoading={isWithdrawing}
              disabled={!canWithdraw}
              className="shrink-0"
            >
              <Wallet className="h-4 w-4 mr-1.5" />
              Withdraw {formatUsd(balance.availableCents)}
            </Button>
          </div>
          {!balance.connectReady ? (
            <p className="mt-3 text-body-sm text-themed-dim">
              Connect your payout account below before withdrawing.
            </p>
          ) : balance.availableCents < balance.minWithdrawalCents ? (
            <p className="mt-3 text-body-sm text-themed-dim">
              You need at least {formatUsd(balance.minWithdrawalCents)} available to withdraw.
            </p>
          ) : null}
        </div>
      ) : null}

      <ConnectPayoutsCard />

      {data.attributions.length === 0 ? (
        <EmptyState
          icon={UserPlus}
          title="No referrals yet"
          description="Share your link to start tracking clicks, sign-ups and conversions."
        />
      ) : (
        <section className="space-y-3">
          <div>
            <h2 className="text-heading-3 text-themed">Referred creators</h2>
            <p className="text-body-sm text-themed-muted">
              Track sign-ups and conversions from your link.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-themed text-left text-xs uppercase tracking-wide text-themed-dim">
                  <th className="px-6 py-3 font-medium">Referred</th>
                  <th className="px-6 py-3 font-medium">Status</th>
                  <th className="px-6 py-3 font-medium">Clicked</th>
                  <th className="px-6 py-3 font-medium">Signed up</th>
                  <th className="px-6 py-3 font-medium">Converted</th>
                  <th className="px-6 py-3 font-medium text-right">Earned</th>
                </tr>
              </thead>
              <tbody>
                {data.attributions.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-themed/60 last:border-0 hover:bg-[color-mix(in_srgb,var(--surface-hover)_50%,transparent)]"
                  >
                    <td className="px-6 py-4">
                      <p className="font-medium text-themed">{displayName(row)}</p>
                      {row.referredEmailMasked ? (
                        <p className="text-xs text-themed-dim">
                          {row.referredEmailMasked}
                        </p>
                      ) : null}
                    </td>
                    <td className="px-6 py-4">
                      <Badge variant={statusVariant(row.status)}>
                        {row.statusLabel}
                      </Badge>
                    </td>
                    <td className="px-6 py-4 text-themed-muted whitespace-nowrap">
                      {format(new Date(row.clickedAt), "MMM d, yyyy")}
                    </td>
                    <td className="px-6 py-4 text-themed-muted whitespace-nowrap">
                      {row.signedUpAt
                        ? format(new Date(row.signedUpAt), "MMM d, yyyy")
                        : "—"}
                    </td>
                    <td className="px-6 py-4 text-themed-muted whitespace-nowrap">
                      {row.convertedAt
                        ? format(new Date(row.convertedAt), "MMM d, yyyy")
                        : "—"}
                    </td>
                    <td className="px-6 py-4 text-right font-medium tabular-nums text-themed">
                      {row.commissionCents > 0
                        ? formatUsd(row.commissionCents)
                        : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  );
}
