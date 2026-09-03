"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  Gift,
  Save,
  CheckCircle2,
  DollarSign,
  Clock,
  CreditCard,
  Power,
  MousePointerClick,
  UserPlus,
  TrendingUp,
  Percent,
  Wallet,

  RefreshCw,
  Ban,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { StatCard } from "@/components/ui/StatCard";
import {
  SettingField,
  SettingTextField,
} from "./AdminUI";
import { AdminSectionHeader } from "./AdminSectionHeader";
import { AdminToggle } from "./AdminPrimitives";
import type { ReferralProgramSettingsDto } from "@/lib/referral/types";

interface SettingsGroupProps {
  icon: typeof Gift;
  iconBg: string;
  iconColor: string;
  title: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}

interface ReferralSummary {
  clicks: number;
  signups: number;
  conversions: number;
  conversionRate: number;
  totalPaidOutCents: number;
}

interface ReferralAttributionRow {
  id: string;
  referrerEmail: string;
  referrerName: string | null;
  referredEmail: string | null;
  referredName: string | null;
  status: string;
  statusLabel: string;
  clickedAt: string;
  signedUpAt: string | null;
  convertedAt: string | null;
  commissionCents: number;
  invalidReason: string | null;
}

interface TopReferrerRow {
  referrerId: string;
  referrerEmail: string;
  referrerName: string | null;
  clicks: number;
  signups: number;
  conversions: number;
  earningsCents: number;
}

interface ReferralAnalyticsPayload {
  summary: ReferralSummary;
  attributions: ReferralAttributionRow[];
  total: number;
  page: number;
  limit: number;
  topReferrers: TopReferrerRow[];
}

const STATUS_FILTERS = [
  "",
  "CLICKED",
  "SIGNED_UP",
  "CONVERTED",
  "INVALID",
  "REVERSED",
] as const;

const STATUS_BADGE: Record<string, string> = {
  CLICKED: "bg-[var(--surface-hover)] text-themed-muted border-themed",
  SIGNED_UP: "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)] border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)]",
  CONVERTED: "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] border-[color-mix(in_srgb,var(--color-success)_30%,transparent)]",
  INVALID: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
  REVERSED: "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)] border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
};

function SettingsGroup({
  icon: Icon,
  iconBg,
  iconColor,
  title,
  hint,
  className,
  children,
}: SettingsGroupProps) {
  return (
    <div
      className={`rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4 ${className ?? ""}`}
    >
      <div className="flex items-start gap-3 border-b border-themed pb-4">
        <span
          className={`flex h-9 w-9 items-center justify-center rounded-lg ${iconBg}`}
          aria-hidden
        >
          <Icon className={`h-4 w-4 ${iconColor}`} />
        </span>
        <div>
          <h3 className="text-body-sm text-themed">{title}</h3>
          {hint && <p className="text-xs text-themed-muted">{hint}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}

function centsToUsd(cents: number): number {
  return Math.round(cents) / 100;
}

function usdToCents(usd: number): number {
  return Math.round(usd * 100);
}

function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString();
}

function AdminReferralsAnalyticsSection() {
  const [data, setData] = useState<ReferralAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [invalidatingId, setInvalidatingId] = useState<string | null>(null);

  const loadAnalytics = useCallback(
    async (statusFilter?: string, pageNum?: number) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        const f = statusFilter ?? filter;
        const p = pageNum ?? page;
        if (f) params.set("status", f);
        params.set("page", String(p));
        params.set("limit", "20");
        const res = await fetch(`/api/admin/referrals?${params}`);
        if (res.ok) {
          setData((await res.json()) as ReferralAnalyticsPayload);
        }
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    },
    [filter, page],
  );

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  const totalPages = data ? Math.ceil(data.total / data.limit) : 0;

  const handleInvalidate = async (id: string) => {
    const reason = window.prompt("Reason for invalidating this attribution?");
    if (!reason?.trim()) return;

    setInvalidatingId(id);
    try {
      const res = await fetch(`/api/admin/referrals/${id}/invalidate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      if (res.ok) {
        void loadAnalytics();
      } else {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        window.alert(json.error ?? "Failed to invalidate attribution");
      }
    } finally {
      setInvalidatingId(null);
    }
  };

  return (
    <div className="space-y-6 border-t border-themed pt-8">
      <AdminSectionHeader
        eyebrow="Program analytics"
        title={
          <>
            Referral <em>analytics</em>
          </>
        }
        description="Funnel KPIs, all attributions, and top referrers across the program."
        icon={TrendingUp}
        accent="blue"
      />

      {data?.summary && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
          <StatCard
            label="Clicks"
            value={data.summary.clicks}
            icon={MousePointerClick}
          />
          <StatCard
            label="Signups"
            value={data.summary.signups}
            icon={UserPlus}
            tone="warn"
          />
          <StatCard
            label="Conversions"
            value={data.summary.conversions}
            icon={TrendingUp}
            tone="ok"
          />
          <StatCard
            label="Conversion rate"
            value={`${data.summary.conversionRate}%`}
            icon={Percent}
          />
          <StatCard
            label="Total paid out"
            value={formatUsd(data.summary.totalPaidOutCents)}
            icon={Wallet}
            tone="ok"
          />
        </div>
      )}

      {data && data.topReferrers.length > 0 && (
        <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
          <h3 className="mb-4 flex items-center gap-2 text-caption text-themed-muted">
            <Users className="h-4 w-4" />
            Top referrers
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead>
                <tr className="border-b border-themed text-micro uppercase text-themed-dim">
                  <th className="pb-2 pr-4 font-medium">Referrer</th>
                  <th className="pb-2 pr-4 font-medium">Clicks</th>
                  <th className="pb-2 pr-4 font-medium">Signups</th>
                  <th className="pb-2 pr-4 font-medium">Conversions</th>
                  <th className="pb-2 font-medium">Earnings</th>
                </tr>
              </thead>
              <tbody>
                {data.topReferrers.map((row) => (
                  <tr
                    key={row.referrerId}
                    className="border-b border-themed last:border-0"
                  >
                    <td className="py-2.5 pr-4">
                      <div className="text-themed">
                        {row.referrerName ?? row.referrerEmail}
                      </div>
                      <div className="text-xs text-themed-dim">
                        {row.referrerEmail}
                      </div>
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-themed-muted">
                      {row.clicks}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-themed-muted">
                      {row.signups}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums text-themed-muted">
                      {row.conversions}
                    </td>
                    <td className="py-2.5 font-mono tabular-nums text-themed">
                      {formatUsd(row.earningsCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {STATUS_FILTERS.map((f) => (
          <button
            key={f || "all"}
            type="button"
            onClick={() => {
              setFilter(f);
              setPage(1);
              void loadAnalytics(f, 1);
            }}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
              filter === f
                ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                : "text-themed-muted hover:text-themed hover:bg-[var(--surface-hover)]"
            }`}
          >
            {f === ""
              ? "All"
              : f.charAt(0) + f.slice(1).toLowerCase().replace("_", " ")}
          </button>
        ))}
        <button
          type="button"
          onClick={() => void loadAnalytics()}
          className="ml-auto flex items-center gap-1 rounded-lg bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      {loading && !data ? (
        <div className="flex items-center justify-center py-16">
          <RippleLoader variant="inline" />
        </div>
      ) : !data || data.attributions.length === 0 ? (
        <div className="surface-card py-16 text-center text-sm text-themed-muted">
          No attributions found
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-themed bg-[var(--surface)]">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead>
              <tr className="border-b border-themed bg-[var(--surface-secondary)] text-micro uppercase text-themed-dim">
                <th className="px-4 py-3 font-medium">Referrer</th>
                <th className="px-4 py-3 font-medium">Referred</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Clicked</th>
                <th className="px-4 py-3 font-medium">Signed up</th>
                <th className="px-4 py-3 font-medium">Converted</th>
                <th className="px-4 py-3 font-medium">Commission</th>
                <th className="px-4 py-3 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.attributions.map((row) => {
                const canInvalidate =
                  row.status !== "INVALID" && row.status !== "REVERSED";
                return (
                  <tr
                    key={row.id}
                    className="border-b border-themed last:border-0"
                  >
                    <td className="px-4 py-3">
                      <div className="text-themed">
                        {row.referrerName ?? row.referrerEmail}
                      </div>
                      <div className="text-xs text-themed-dim">
                        {row.referrerEmail}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {row.referredEmail ? (
                        <>
                          <div className="text-themed">
                            {row.referredName ?? row.referredEmail}
                          </div>
                          <div className="text-xs text-themed-dim">
                            {row.referredEmail}
                          </div>
                        </>
                      ) : (
                        <span className="text-themed-dim">Anonymous click</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex rounded-lg border px-2 py-1 text-xs font-medium ${
                          STATUS_BADGE[row.status] ?? STATUS_BADGE.CLICKED
                        }`}
                      >
                        {row.statusLabel}
                      </span>
                      {row.invalidReason && (
                        <p className="mt-1 text-xs text-[var(--color-danger)]">
                          {row.invalidReason}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-themed-muted">
                      {formatDate(row.clickedAt)}
                    </td>
                    <td className="px-4 py-3 text-xs text-themed-muted">
                      {formatDate(row.signedUpAt)}
                    </td>
                    <td className="px-4 py-3 text-xs text-themed-muted">
                      {formatDate(row.convertedAt)}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-themed">
                      {row.commissionCents > 0
                        ? formatUsd(row.commissionCents)
                        : "—"}
                    </td>
                    <td className="px-4 py-3">
                      {canInvalidate ? (
                        <button
                          type="button"
                          onClick={() => void handleInvalidate(row.id)}
                          disabled={invalidatingId === row.id}
                          className="inline-flex items-center gap-1 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] px-2.5 py-1 text-xs font-medium text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] disabled:opacity-40"
                        >
                          {invalidatingId === row.id ? (
                            <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
                          ) : (
                            <Ban className="h-3 w-3" />
                          )}
                          Invalidate
                        </button>
                      ) : (
                        <span className="text-xs text-themed-dim">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {totalPages > 1 && data && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            disabled={data.page <= 1}
            onClick={() => {
              const p = data.page - 1;
              setPage(p);
              void loadAnalytics(undefined, p);
            }}
            className="rounded-lg px-3 py-1.5 text-sm text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-30"
          >
            Previous
          </button>
          <span className="text-xs text-themed-dim">
            Page{" "}
            <span className="font-mono tabular-nums">{data.page}</span> of{" "}
            <span className="font-mono tabular-nums">{totalPages}</span>
          </span>
          <button
            type="button"
            disabled={data.page >= totalPages}
            onClick={() => {
              const p = data.page + 1;
              setPage(p);
              void loadAnalytics(undefined, p);
            }}
            className="rounded-lg px-3 py-1.5 text-sm text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-30"
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}

export default function AdminReferralsTab() {
  const [form, setForm] = useState<ReferralProgramSettingsDto | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    setLoadError(null);
    try {
      const res = await fetch("/api/admin/referrals/settings");
      if (!res.ok) {
        setLoadError("Failed to load referral settings");
        return;
      }
      const data = (await res.json()) as ReferralProgramSettingsDto;
      setForm(data);
    } catch {
      setLoadError("Failed to load referral settings");
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async () => {
    if (!form) return;
    setSaving(true);
    setSaveSuccess(false);

    try {
      const res = await fetch("/api/admin/referrals/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: form.enabled,
          referrerRewardCents: form.referrerRewardCents,
          referrerRewardLiteCents: form.referrerRewardLiteCents,
          referrerRewardProCents: form.referrerRewardProCents,
          referrerRewardMaxCents: form.referrerRewardMaxCents,
          attributionWindowDays: form.attributionWindowDays,
          minWithdrawalCents: form.minWithdrawalCents,
          stripeCouponId: form.stripeCouponId || null,
          stripePromotionCodeId: form.stripePromotionCodeId || null,
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as ReferralProgramSettingsDto;
        setForm(data);
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      }
    } catch {
      // ignore
    } finally {
      setSaving(false);
    }
  };

  return (
    <motion.div
      key="referrals"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {!form ? (
        <div className="surface-card flex flex-col items-center justify-center gap-2 py-20 text-themed-muted">
          {loadError ?? "Loading referral settings…"}
        </div>
      ) : (
        <>
          <AdminSectionHeader
            eyebrow="Creator referrals"
            title={
              <>
                Referral <em>program</em>
              </>
            }
            description="Configure the native creator-to-creator referral program: rewards, attribution window, Stripe discount IDs, and minimum withdrawal."
            icon={Gift}
            accent="violet"
          />

          <div className="grid gap-6 lg:grid-cols-2">
            <SettingsGroup
              icon={Power}
              iconBg="bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]"
              iconColor="text-[var(--color-success)]"
              title="Program status"
              hint="Requires REFERRAL_PROGRAM_ENABLED env flag"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={form.enabled}
                onChange={(next) => setForm({ ...form, enabled: next })}
                label="Enable referral program"
                description={
                  form.enabled
                    ? "Attribution and rewards are active when the env flag is on."
                    : "Program is off: referral links will not attribute."
                }
              />
            </SettingsGroup>

            <SettingsGroup
              icon={DollarSign}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Referrer rewards"
              hint="Paid when a referred creator subscribes (Lite, Pro or Max)"
            >
              <SettingField
                label="Lite conversion (USD)"
                value={centsToUsd(form.referrerRewardLiteCents)}
                onChange={(v) =>
                  setForm({
                    ...form,
                    referrerRewardLiteCents: usdToCents(Math.max(0, v)),
                  })
                }
              />
              <SettingField
                label="Pro conversion (USD)"
                value={centsToUsd(form.referrerRewardProCents)}
                onChange={(v) =>
                  setForm({
                    ...form,
                    referrerRewardProCents: usdToCents(Math.max(0, v)),
                  })
                }
              />
              <SettingField
                label="Max conversion (USD)"
                value={centsToUsd(form.referrerRewardMaxCents)}
                onChange={(v) =>
                  setForm({
                    ...form,
                    referrerRewardMaxCents: usdToCents(Math.max(0, v)),
                  })
                }
              />
            </SettingsGroup>

            <SettingsGroup
              icon={Clock}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Attribution window"
              hint="How long the referral cookie lasts"
            >
              <SettingField
                label="Window (days)"
                value={form.attributionWindowDays}
                onChange={(v) =>
                  setForm({
                    ...form,
                    attributionWindowDays: Math.max(1, Math.round(v)),
                  })
                }
              />
            </SettingsGroup>

            <SettingsGroup
              icon={DollarSign}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Withdrawal threshold"
              hint="Minimum approved balance before withdraw"
            >
              <SettingField
                label="Minimum withdrawal (USD)"
                value={centsToUsd(form.minWithdrawalCents)}
                onChange={(v) =>
                  setForm({
                    ...form,
                    minWithdrawalCents: usdToCents(Math.max(0, v)),
                  })
                }
              />
            </SettingsGroup>

            <SettingsGroup
              icon={CreditCard}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Stripe discount"
              hint="Base coupon. Each referrer gets a unique Stripe promotion code auto-created at checkout"
              className="lg:col-span-2"
            >
              <SettingTextField
                label="Stripe Coupon ID"
                value={form.stripeCouponId ?? ""}
                onChange={(v) =>
                  setForm({ ...form, stripeCouponId: v || null })
                }
                placeholder="coupon_xxx"
              />
              <SettingTextField
                label="Legacy program Promotion Code ID"
                value={form.stripePromotionCodeId ?? ""}
                onChange={(v) =>
                  setForm({ ...form, stripePromotionCodeId: v || null })
                }
                placeholder="promo_xxx (fallback only)"
              />
            </SettingsGroup>
          </div>

          <div className="surface-card flex items-center justify-between gap-3 px-5 py-4">
            <div className="text-xs text-themed-muted">
              Changes apply immediately after saving.
            </div>
            <div className="flex items-center gap-3">
              {saveSuccess && (
                <motion.span
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="inline-flex items-center gap-1 text-sm font-medium text-[var(--color-success)]"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Saved
                </motion.span>
              )}
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleSave}
                isLoading={saving}
                disabled={saving}
              >
                <Save className="mr-2 h-4 w-4" />
                Save settings
              </Button>
            </div>
          </div>

          <AdminReferralsAnalyticsSection />
        </>
      )}
    </motion.div>
  );
}
