"use client";

/**
 * Step 1 — Choose your campaign: join an OPEN brand campaign or create your own.
 *
 * Join uses the same joinable browse + POST /api/campaigns/joinable/[id]/join
 * path as the campaigns page. Create uses POST /api/campaigns.
 */

import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Folders, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
  StepError,
} from "@/components/onboarding/WizardChrome";
import {
  CAMPAIGN_COLORS,
  parseWizardCampaign,
  type WizardCampaign,
} from "@/components/onboarding/wizard-core";
import { readableForeground } from "@/lib/brand-theme";
import { PLATFORM_LABELS } from "@/lib/campaign/required-platforms";

interface JoinableCampaign {
  id: string;
  name: string;
  description: string | null;
  color: string;
  logoUrl: string | null;
  brandLabel: string;
  niche: string | null;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  viewBonuses: { views: number; bonus: number }[];
  /** Brand-set required platforms (owner request 2026-07-22). Optional/absent
   *  on older cached payloads — treated as no requirement. */
  requiredPlatforms?: string[];
}

/** Human-facing label for a required-platform badge; unknown values pass
 *  through verbatim rather than disappearing. */
function requiredPlatformLabel(platform: string): string {
  return PLATFORM_LABELS[platform as keyof typeof PLATFORM_LABELS] ?? platform;
}

function fmtJoinViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

function joinPaySummary(j: JoinableCampaign): string {
  if (j.cpmRate != null) {
    const cap = j.cpmCapViews ? ` · cap ${fmtJoinViews(j.cpmCapViews)}` : "";
    return `$${j.cpmRate} per ${fmtJoinViews(j.cpmViewUnit)} views${cap}`;
  }
  if (j.paymentPerVideo != null) {
    const min =
      j.basePayMinViews > 0 ? ` · min ${fmtJoinViews(j.basePayMinViews)} views` : "";
    return `$${j.paymentPerVideo}/video${min}`;
  }
  return "No base pay set";
}

export interface StepCampaignProps {
  readonly onCreated: (campaign: WizardCampaign) => void;
}

export function StepCampaign({ onCreated }: StepCampaignProps) {
  const [tab, setTab] = useState<"join" | "create">("join");
  const [name, setName] = useState("");
  const [color, setColor] = useState<string>(CAMPAIGN_COLORS[0]);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [joinable, setJoinable] = useState<JoinableCampaign[]>([]);
  const [joinableLoading, setJoinableLoading] = useState(true);
  const [joinSearch, setJoinSearch] = useState("");
  const [joiningId, setJoiningId] = useState<string | null>(null);

  useEffect(() => {
    setJoinableLoading(true);
    fetch("/api/campaigns/joinable")
      .then((r) => (r.ok ? r.json() : { campaigns: [] }))
      .then((d) => setJoinable(Array.isArray(d?.campaigns) ? d.campaigns : []))
      .catch(() => setJoinable([]))
      .finally(() => setJoinableLoading(false));
  }, []);

  const resolveCampaignById = async (campaignId: string): Promise<WizardCampaign> => {
    const list = await fetch("/api/campaigns")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!Array.isArray(list)) {
      throw new Error("Joined, but could not load your campaign — refresh and try again");
    }
    const raw = list.find((c: { id?: string }) => c?.id === campaignId);
    const campaign = parseWizardCampaign(raw);
    if (!campaign) {
      throw new Error("Joined, but campaign data was unexpected — refresh and try again");
    }
    return campaign;
  };

  const handleCreate = async () => {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed, color }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof (data as { error?: unknown })?.error === "string"
            ? (data as { error: string }).error
            : "Failed to create campaign";
        throw new Error(msg);
      }
      const campaign = parseWizardCampaign(data);
      if (!campaign) throw new Error("Unexpected response — please try again");
      onCreated(campaign);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create campaign");
    } finally {
      setCreating(false);
    }
  };

  const handleJoin = async (target: JoinableCampaign) => {
    if (joiningId || creating) return;
    setJoiningId(target.id);
    setError(null);
    try {
      const res = await fetch(`/api/campaigns/joinable/${target.id}/join`, {
        method: "POST",
      });
      const data: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const msg =
          typeof (data as { error?: unknown })?.error === "string"
            ? (data as { error: string }).error
            : "Failed to join campaign";
        throw new Error(msg);
      }
      const campaignId = (data as { campaignId?: unknown })?.campaignId;
      if (typeof campaignId !== "string") {
        throw new Error("Unexpected response — please try again");
      }
      const campaign = await resolveCampaignById(campaignId);
      onCreated(campaign);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to join campaign");
    } finally {
      setJoiningId(null);
    }
  };

  const q = joinSearch.trim().toLowerCase();
  const filteredJoinable = q
    ? joinable.filter(
        (j) =>
          j.name.toLowerCase().includes(q) ||
          j.brandLabel.toLowerCase().includes(q) ||
          (j.niche?.toLowerCase().includes(q) ?? false),
      )
    : joinable;

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Folders}
        kicker="Step 1"
        title={tab === "join" ? "Join a campaign" : "Create your campaign"}
        sub={
          tab === "join"
            ? "Already part of a brand? Browse open campaigns you can join — no invite code needed. Pay, hashtags, and limits come from the brand."
            : "A campaign groups everything for one content project — accounts, scheduled posts, views, and earnings. This is your real campaign, not a demo."
        }
      />

      <motion.div variants={stepItemVariants}>
        <Card className="p-5 space-y-5">
          <div className="flex gap-1 p-1 rounded-xl bg-black/5 dark:bg-black/5 dark:bg-white/5">
            {(
              [
                ["join", "Join a campaign"],
                ["create", "Create your own"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTab(key);
                  setError(null);
                }}
                className={cn(
                  "flex-1 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors",
                  tab === key
                    ? "bg-[var(--surface)] text-themed shadow-sm"
                    : "text-themed-dim hover:text-themed",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "join" ? (
            <div className="space-y-3">
              {!joinableLoading && joinable.length > 0 && (
                <input
                  type="search"
                  value={joinSearch}
                  onChange={(e) => setJoinSearch(e.target.value)}
                  placeholder="Search by campaign, brand, or niche…"
                  className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:border-[var(--link)]/50"
                />
              )}
              {joinableLoading ? (
                <p className="text-sm text-themed-dim text-center py-6">
                  Loading open campaigns…
                </p>
              ) : joinable.length === 0 ? (
                <div className="text-center py-6 space-y-2">
                  <p className="text-sm text-themed-muted">
                    No open campaigns right now.
                  </p>
                  <p className="text-xs text-themed-dim">
                    Switch to &ldquo;Create your own&rdquo; to start a personal campaign, or
                    ask your brand for an invite code from the campaigns page later.
                  </p>
                </div>
              ) : filteredJoinable.length === 0 ? (
                <p className="text-sm text-themed-dim text-center py-6">
                  No campaigns match &ldquo;{joinSearch.trim()}&rdquo;.
                </p>
              ) : (
                filteredJoinable.map((j) => (
                  <div
                    key={j.id}
                    className="p-3 rounded-xl border border-themed hover:border-[color-mix(in_srgb,var(--link)_40%,transparent)] transition-colors space-y-2.5"
                  >
                    <div className="flex items-center gap-3">
                      {j.logoUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={j.logoUrl}
                          alt=""
                          className="w-9 h-9 rounded-lg object-cover shrink-0 border border-themed"
                        />
                      ) : (
                        <span
                          className="w-9 h-9 rounded-lg shrink-0 flex items-center justify-center text-sm font-semibold"
                          style={{
                            backgroundColor: j.color,
                            color: readableForeground(j.color),
                          }}
                        >
                          {j.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-themed truncate">
                            {j.name}
                          </p>
                          {j.niche && (
                            <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)]">
                              {j.niche}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-themed-dim truncate">{j.brandLabel}</p>
                      </div>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => void handleJoin(j)}
                        isLoading={joiningId === j.id}
                      >
                        Join
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="rounded-lg border border-themed px-2.5 py-1.5">
                        <p className="text-[10px] uppercase tracking-wide text-themed-dim">
                          Payment
                        </p>
                        <p className="text-xs text-themed">{joinPaySummary(j)}</p>
                      </div>
                      <div className="rounded-lg border border-themed px-2.5 py-1.5">
                        <p className="text-[10px] uppercase tracking-wide text-themed-dim">
                          View bonuses
                        </p>
                        {j.viewBonuses.length > 0 ? (
                          <p className="text-xs text-themed">
                            {j.viewBonuses
                              .map((b) => `${fmtJoinViews(b.views)} → +$${b.bonus}`)
                              .join(" · ")}
                          </p>
                        ) : (
                          <p className="text-xs text-themed-dim">None</p>
                        )}
                      </div>
                    </div>
                    {(j.requiredPlatforms?.length ?? 0) > 0 && (
                      <div
                        data-testid={`joinable-required-platforms-${j.id}`}
                        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)]0/5 px-2.5 py-1.5"
                      >
                        <span className="text-[10px] uppercase tracking-wide text-[var(--color-warning)]">
                          Requires
                        </span>
                        {j.requiredPlatforms!.map((p) => (
                          <span
                            key={p}
                            className="rounded-full bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-warning)]"
                          >
                            {requiredPlatformLabel(p)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          ) : (
            <>
              <div>
                <label
                  htmlFor="wizard-campaign-name"
                  className="block text-sm font-medium text-themed-muted mb-2"
                >
                  Campaign name
                </label>
                <input
                  id="wizard-campaign-name"
                  type="text"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreate();
                  }}
                  placeholder="e.g. Study Content, Fitness Clips…"
                  className="w-full bg-black/5 dark:bg-black/5 dark:bg-white/5 border border-themed focus:border-[var(--link)]/50 rounded-xl px-4 py-3 text-themed text-sm focus:outline-none transition-all"
                  autoFocus
                />
              </div>

              <div>
                <span className="block text-sm font-medium text-themed-muted mb-2">
                  Color
                </span>
                <div className="flex flex-wrap gap-3">
                  {CAMPAIGN_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Use color ${c}`}
                      onClick={() => setColor(c)}
                      className={cn(
                        "h-9 w-9 rounded-full flex items-center justify-center transition-transform",
                        color === c
                          ? "ring-2 ring-offset-2 ring-[var(--focus)] ring-offset-white dark:ring-offset-black scale-110"
                          : "hover:scale-105",
                      )}
                      style={{ backgroundColor: c }}
                    >
                      {color === c && <Check className="h-4 w-4 text-[var(--accent-fill-label)]" />}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </Card>
      </motion.div>

      <StepError message={error} />

      {tab === "create" && (
        <StepActions
          primaryLabel="Create campaign"
          onPrimary={() => void handleCreate()}
          primaryDisabled={name.trim().length === 0}
          loading={creating}
        />
      )}
    </motion.div>
  );
}
