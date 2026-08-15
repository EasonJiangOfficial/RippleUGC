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
import { Button } from "@/components/ui/Button";
import { Avatar } from "@/components/ui/Avatar";
import { Tabs } from "@/components/ui/Tabs";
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
import { PLATFORM_LABELS } from "@/lib/campaign/required-platforms";

/** The two sources a first campaign can come from. */
const SOURCE_TABS = [
  { id: "join", label: "Join a campaign" },
  { id: "create", label: "Create your own" },
] as const;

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
      throw new Error("Joined, but could not load your campaign. Refresh and try again");
    }
    const raw = list.find((c: { id?: string }) => c?.id === campaignId);
    const campaign = parseWizardCampaign(raw);
    if (!campaign) {
      throw new Error("Joined, but campaign data was unexpected. Refresh and try again");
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
      if (!campaign) throw new Error("Unexpected response. Please try again");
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
        throw new Error("Unexpected response. Please try again");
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
            ? "Already part of a brand? Browse open campaigns you can join, no invite code needed. Pay, hashtags, and limits come from the brand."
            : "A campaign groups everything for one content project: accounts, scheduled posts, views, and earnings. This is your real campaign, not a demo."
        }
      />

      <motion.div variants={stepItemVariants}>
        <div className="surface-card p-5 space-y-5">
          <Tabs
            items={SOURCE_TABS}
            value={tab}
            onChange={(key) => {
              setTab(key);
              setError(null);
            }}
            variant="segmented"
            label="Where your first campaign comes from"
          />

          {tab === "join" ? (
            <div className="space-y-3">
              {!joinableLoading && joinable.length > 0 && (
                <input
                  type="search"
                  value={joinSearch}
                  onChange={(e) => setJoinSearch(e.target.value)}
                  placeholder="Search by campaign, brand, or niche…"
                  className="glass-input w-full px-3 py-2 text-body-sm focus:outline-none"
                />
              )}
              {joinableLoading ? (
                <p className="text-body-sm text-themed-muted text-center py-6">
                  Loading open campaigns…
                </p>
              ) : joinable.length === 0 ? (
                <div className="text-center py-6 space-y-2">
                  <p className="text-body-sm text-themed-muted">
                    No open campaigns right now.
                  </p>
                  <p className="text-body-sm text-themed-dim">
                    Switch to &ldquo;Create your own&rdquo; to start a personal campaign, or
                    ask your brand for an invite code from the campaigns page later.
                  </p>
                </div>
              ) : filteredJoinable.length === 0 ? (
                <p className="text-body-sm text-themed-muted text-center py-6">
                  No campaigns match &ldquo;{joinSearch.trim()}&rdquo;.
                </p>
              ) : (
                filteredJoinable.map((j) => (
                  <div
                    key={j.id}
                    className="p-3 border border-[var(--hairline)] space-y-2.5 transition-colors duration-state ease-state hover:border-[var(--border-strong)]"
                  >
                    <div className="flex items-center gap-3">
                      <Avatar src={j.logoUrl} name={j.name} size={36} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="text-body-sm font-medium text-themed truncate">
                            {j.name}
                          </p>
                          {j.niche && (
                            <span className="shrink-0 rounded-sm border border-current px-1.5 font-mono text-micro uppercase text-themed-muted">
                              {j.niche}
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-micro text-themed-muted truncate">
                          {j.brandLabel}
                        </p>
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
                      <div className="border border-[var(--hairline)] px-2.5 py-1.5">
                        <p className="font-mono text-micro uppercase text-themed-muted">
                          Payment
                        </p>
                        <p className="font-mono text-mono-data tabular-nums text-themed">
                          {joinPaySummary(j)}
                        </p>
                      </div>
                      <div className="border border-[var(--hairline)] px-2.5 py-1.5">
                        <p className="font-mono text-micro uppercase text-themed-muted">
                          View bonuses
                        </p>
                        {j.viewBonuses.length > 0 ? (
                          <p className="font-mono text-mono-data tabular-nums text-themed">
                            {j.viewBonuses
                              .map((b) => `${fmtJoinViews(b.views)} → +$${b.bonus}`)
                              .join(" · ")}
                          </p>
                        ) : (
                          <p className="font-mono text-mono-data text-themed-muted">None</p>
                        )}
                      </div>
                    </div>
                    {(j.requiredPlatforms?.length ?? 0) > 0 && (
                      <div
                        data-testid={`joinable-required-platforms-${j.id}`}
                        className="flex flex-wrap items-center gap-1.5 border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] px-2.5 py-1.5"
                      >
                        <span className="font-mono text-micro uppercase text-[var(--color-warning)]">
                          Requires
                        </span>
                        {j.requiredPlatforms!.map((p) => (
                          <span
                            key={p}
                            className="rounded-sm border border-current px-1.5 font-mono text-micro uppercase text-[var(--color-warning)]"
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
                  className="block font-mono text-micro uppercase text-themed-muted mb-2"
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
                  className="glass-input w-full px-4 py-3 text-body focus:outline-none"
                  autoFocus
                />
              </div>

              <div>
                <span className="block font-mono text-micro uppercase text-themed-muted mb-2">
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
                        "h-9 w-9 flex items-center justify-center transition-colors duration-state ease-state",
                        color === c
                          ? "ring-2 ring-offset-2 ring-[var(--color-primary)] ring-offset-[var(--surface)]"
                          : "",
                      )}
                      style={{ backgroundColor: c }}
                    >
                      {color === c && <Check className="h-4 w-4 text-white" />}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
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
