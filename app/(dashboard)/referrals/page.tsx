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
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { ConnectPayoutsCard } from "@/components/creator/ConnectPayoutsCard";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { readApiFailure, apiFailureToast } from "@/lib/api/failure-reason";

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
  liteCents: number;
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

function statusVariant(
  status: string,
): "default" | "success" | "warning" | "error" {
  switch (status) {
    case "CONVERTED":
      return "success";
    case "SIGNED_UP":
      return "warning";
    case "INVALID":
    case "REVERSED":
      return "error";
    default:
      return "default";
  }
}

function StatCard({
  label,
  value,
  icon: Icon,
  sub,
}: {
  label: string;
  value: string;
  icon: typeof Gift;
  sub?: string;
}) {
  return (
    <GlassCard className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-themed-dim">
            {label}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-themed">
            {value}
          </p>
          {sub ? (
            <p className="mt-1 text-xs text-themed-muted">{sub}</p>
          ) : null}
        </div>
        <div className="rounded-xl border border-themed bg-[var(--surface-secondary)] p-2.5 text-[var(--color-primary)]">
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </GlassCard>
  );
}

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
      if (!res.ok) {
        // This route answers 403 `{ error: "Forbidden" }` and 404
        // `{ error: "Not found" }`, and both used to become the toast VERBATIM.
        // `readApiFailure` keeps a bare token out of `reason` and appends the
        // status, which is what turns a support screenshot into a diagnosis.
        toast.error(
          apiFailureToast("Withdrawal failed", await readApiFailure(res)),
        );
        return;
      }
      const json = (await res.json()) as { amountCents?: number };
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
      <GlassCard className="p-8 text-center">
        <p className="text-themed-muted">Referrals are not available right now.</p>
      </GlassCard>
    );
  }

  const canWithdraw =
    balance != null &&
    balance.connectReady &&
    balance.availableCents >= balance.minWithdrawalCents;

  const displayName = (row: ReferralAttributionRow) =>
    row.referredName ?? row.referredEmailMasked ?? "Anonymous visitor";

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-themed flex items-center gap-2">
            <Gift className="h-7 w-7 text-[var(--color-primary)]" />
            Referrals
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Share your link and earn when referred creators subscribe.
            {data.rewards ? (
              <>
                {" "}
                You earn{" "}
                <span className="font-medium text-themed">
                  {formatUsd(data.rewards.liteCents)}
                </span>{" "}
                for Lite,{" "}
                <span className="font-medium text-themed">
                  {formatUsd(data.rewards.proCents)}
                </span>{" "}
                for Pro and{" "}
                <span className="font-medium text-themed">
                  {formatUsd(data.rewards.maxCents)}
                </span>{" "}
                for Max.
              </>
            ) : null}
          </p>
        </div>
      </div>

      <GlassCard className="p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wide text-themed-dim">
              Your referral link
            </p>
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2.5">
              <Link2 className="h-4 w-4 shrink-0 text-themed-dim" />
              <span className="truncate text-sm text-themed font-mono">
                {data.referralLink ?? "—"}
              </span>
            </div>
            {data.code ? (
              <p className="mt-2 text-xs text-themed-dim">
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
      </GlassCard>

      {data.rewards ? (
        <GlassCard className="p-6">
          <p className="text-xs font-medium uppercase tracking-wide text-themed-dim">
            Your rewards
          </p>
          <p className="mt-2 text-sm text-themed-muted">
            You earn when a referred creator&apos;s first subscription invoice
            is actually paid. A free trial does not pay a reward on its own.
            The reward lands when the trial ends and the first charge goes
            through.
          </p>
          <ul className="mt-4 grid gap-3 sm:grid-cols-3">
            <li className="rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wide text-themed-dim">
                Lite subscription
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-themed">
                {formatUsd(data.rewards.liteCents)}
              </p>
            </li>
            <li className="rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wide text-themed-dim">
                Pro subscription
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-themed">
                {formatUsd(data.rewards.proCents)}
              </p>
            </li>
            <li className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)] px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wide text-[var(--color-primary)]">
                Max subscription
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums text-themed">
                {formatUsd(data.rewards.maxCents)}
              </p>
            </li>
          </ul>
          <p className="mt-3 text-xs text-themed-dim">
            Referred creators also receive your referral discount on their first
            paid month at checkout.
          </p>
        </GlassCard>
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
        <GlassCard className="p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-themed-dim">
                Withdraw earnings
              </p>
              <p className="mt-2 text-sm text-themed-muted">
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
            <p className="mt-3 text-xs text-themed-dim">
              Connect your payout account below before withdrawing.
            </p>
          ) : balance.availableCents < balance.minWithdrawalCents ? (
            <p className="mt-3 text-xs text-themed-dim">
              You need at least {formatUsd(balance.minWithdrawalCents)} available to withdraw.
            </p>
          ) : null}
        </GlassCard>
      ) : null}

      <ConnectPayoutsCard />

      <GlassCard className="overflow-hidden">
        <div className="border-b border-themed px-6 py-4">
          <h2 className="text-lg font-semibold text-themed">Referred creators</h2>
          <p className="text-sm text-themed-muted">
            Track sign-ups and conversions from your link.
          </p>
        </div>

        {data.attributions.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-themed-muted">No referrals yet.</p>
            <p className="mt-1 text-sm text-themed-dim">
              Share your link to start tracking clicks and sign-ups.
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
