"use client";

import React, { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Plus,
  Copy,
  Check,
  Users,
  Eye,
  FileVideo,
  Mail,
  Link2,
  ChevronDown,
  ChevronUp,
  X,
  Trash2,
  Palette,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ViewBonus {
  views: number;
  bonus: number;
}

interface BrandCampaign {
  id: string;
  name: string;
  description: string | null;
  color: string;
  paymentPerVideo: number | null;
  viewBonuses: ViewBonus[] | null;
  inviteCode: string | null;
  createdAt: string;
  creatorCount: number;
  publishedPostCount: number;
  totalViews: number;
}

interface CreateCampaignPayload {
  name: string;
  description: string;
  color: string;
  paymentPerVideo: number | null;
  viewBonuses: ViewBonus[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COLOR_OPTIONS = [
  "#3b82f6",
  "#06b6d4",
  "#8b5cf6",
  "#ec4899",
  "#f97316",
  "#10b981",
  "#ef4444",
  "#eab308",
];

const EMPTY_FORM: CreateCampaignPayload = {
  name: "",
  description: "",
  color: COLOR_OPTIONS[0],
  paymentPerVideo: null,
  viewBonuses: [],
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max).trimEnd() + "...";
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function CopiedIndicator({ copied }: { copied: boolean }) {
  return (
    <AnimatePresence>
      {copied && (
        <motion.span
          initial={{ opacity: 0, x: -4 }}
          animate={{ opacity: 1, x: 0 }}
          exit={{ opacity: 0 }}
          className="text-xs text-emerald-400"
        >
          Copied!
        </motion.span>
      )}
    </AnimatePresence>
  );
}

function StatItem({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center gap-1.5 text-sm text-themed-muted">
      <Icon size={14} className="text-cyan-400" />
      <span>{value}</span>
      <span className="hidden sm:inline">{label}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Invite Popover
// ---------------------------------------------------------------------------

function InvitePopover({
  campaign,
  onClose,
}: {
  campaign: BrandCampaign;
  onClose: () => void;
}) {
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inviteLink =
    typeof window !== "undefined" && campaign.inviteCode
      ? `${window.location.origin}/invite/${campaign.inviteCode}`
      : "";

  const copyLink = async () => {
    if (!inviteLink) return;
    await navigator.clipboard.writeText(inviteLink);
    setLinkCopied(true);
    setTimeout(() => setLinkCopied(false), 2000);
  };

  const sendInvite = async () => {
    if (!email.trim()) return;
    setSending(true);
    setError(null);
    setSent(false);

    try {
      const res = await fetch(`/api/brand/campaigns/${campaign.id}/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Failed to send invite");
      }

      setSent(true);
      setEmail("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send invite");
    } finally {
      setSending(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      className="absolute right-0 top-full z-30 mt-2 w-80 rounded-xl border border-white/10 bg-black/80 backdrop-blur-xl p-4 shadow-2xl"
    >
      <div className="flex items-center justify-between mb-3">
        <h4 className="text-sm font-semibold text-themed">Invite Creators</h4>
        <button onClick={onClose} className="text-themed-muted hover:text-themed">
          <X size={16} />
        </button>
      </div>

      {/* Invite link */}
      {campaign.inviteCode && (
        <div className="mb-3">
          <label className="block text-xs text-themed-muted mb-1">
            Invite Link
          </label>
          <div className="flex items-center gap-2">
            <div className="flex-1 truncate rounded-lg bg-white/5 px-3 py-2 text-xs text-themed-muted font-mono">
              {inviteLink}
            </div>
            <Button size="sm" variant="ghost" onClick={copyLink}>
              {linkCopied ? <Check size={14} /> : <Copy size={14} />}
            </Button>
          </div>
          <CopiedIndicator copied={linkCopied} />
        </div>
      )}

      {/* Email invite */}
      <div>
        <label className="block text-xs text-themed-muted mb-1">
          Send via Email
        </label>
        <div className="flex items-center gap-2">
          <Input
            type="email"
            placeholder="creator@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            icon={Mail}
            className="h-9 text-xs"
          />
          <Button
            size="sm"
            variant="primary"
            onClick={sendInvite}
            isLoading={sending}
            disabled={!email.trim()}
          >
            Send
          </Button>
        </div>
        {error && <p className="mt-1 text-xs text-red-400">{error}</p>}
        {sent && (
          <p className="mt-1 text-xs text-emerald-400">Invite sent!</p>
        )}
      </div>
    </motion.div>
  );
}

// ---------------------------------------------------------------------------
// Campaign Card
// ---------------------------------------------------------------------------

function CampaignCard({
  campaign,
  index,
}: {
  campaign: BrandCampaign;
  index: number;
}) {
  const [inviteOpen, setInviteOpen] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);

  const copyCode = async () => {
    if (!campaign.inviteCode) return;
    await navigator.clipboard.writeText(campaign.inviteCode);
    setCodeCopied(true);
    setTimeout(() => setCodeCopied(false), 2000);
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: index * 0.08, ease: "easeOut" }}
    >
      <GlassCard className="flex flex-col gap-4" glowColor="accent">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <span
              className="block h-3 w-3 rounded-full ring-2 ring-white/20"
              style={{ backgroundColor: campaign.color }}
            />
            <h3 className="text-lg font-semibold text-themed">
              {campaign.name}
            </h3>
          </div>
          <Badge variant="glass">
            {new Date(campaign.createdAt).toLocaleDateString()}
          </Badge>
        </div>

        {/* Description */}
        {campaign.description && (
          <p className="text-sm text-themed-muted leading-relaxed">
            {truncate(campaign.description, 120)}
          </p>
        )}

        {/* Stats */}
        <div className="flex flex-wrap gap-4">
          <StatItem
            icon={Users}
            label="creators"
            value={formatNumber(campaign.creatorCount)}
          />
          <StatItem
            icon={FileVideo}
            label="published"
            value={formatNumber(campaign.publishedPostCount)}
          />
          <StatItem
            icon={Eye}
            label="views"
            value={formatNumber(campaign.totalViews)}
          />
        </div>

        {/* Payment info */}
        {(campaign.paymentPerVideo !== null ||
          (campaign.viewBonuses && campaign.viewBonuses.length > 0)) && (
          <div className="flex flex-wrap gap-2">
            {campaign.paymentPerVideo !== null && (
              <Badge variant="success">
                ${campaign.paymentPerVideo.toFixed(2)} / video
              </Badge>
            )}
            {campaign.viewBonuses?.map((vb, i) => (
              <Badge key={i} variant="default">
                +${vb.bonus} at {formatNumber(vb.views)} views
              </Badge>
            ))}
          </div>
        )}

        {/* Invite code */}
        {campaign.inviteCode && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-themed-muted">Code:</span>
            <code className="rounded bg-white/5 px-2 py-1 font-mono text-cyan-300">
              {campaign.inviteCode}
            </code>
            <button
              onClick={copyCode}
              className="text-themed-muted hover:text-themed transition-colors"
              title="Copy invite code"
            >
              {codeCopied ? <Check size={14} /> : <Copy size={14} />}
            </button>
            <CopiedIndicator copied={codeCopied} />
          </div>
        )}

        {/* Actions */}
        <div className="relative flex items-center gap-2 pt-1">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setInviteOpen((prev) => !prev)}
          >
            <Link2 size={14} className="mr-1.5" />
            Invite
          </Button>
          <Button size="sm" variant="ghost">
            Manage
          </Button>

          <AnimatePresence>
            {inviteOpen && (
              <InvitePopover
                campaign={campaign}
                onClose={() => setInviteOpen(false)}
              />
            )}
          </AnimatePresence>
        </div>
      </GlassCard>
    </motion.div>
  );
}

// ---------------------------------------------------------------------------
// Create Campaign Form
// ---------------------------------------------------------------------------

function CreateCampaignForm({
  onCreated,
  onCancel,
}: {
  onCreated: () => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<CreateCampaignPayload>({ ...EMPTY_FORM });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const updateField = <K extends keyof CreateCampaignPayload>(
    key: K,
    value: CreateCampaignPayload[K],
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  // View bonus helpers -------------------------------------------------------

  const addBonusRow = () => {
    updateField("viewBonuses", [
      ...form.viewBonuses,
      { views: 0, bonus: 0 },
    ]);
  };

  const updateBonus = (
    index: number,
    field: keyof ViewBonus,
    value: number,
  ) => {
    const updated = form.viewBonuses.map((vb, i) =>
      i === index ? { ...vb, [field]: value } : vb,
    );
    updateField("viewBonuses", updated);
  };

  const removeBonus = (index: number) => {
    updateField(
      "viewBonuses",
      form.viewBonuses.filter((_, i) => i !== index),
    );
  };

  // Submit -------------------------------------------------------------------

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!form.name.trim()) {
      setError("Campaign name is required.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const payload = {
        ...form,
        name: form.name.trim(),
        description: form.description.trim(),
        viewBonuses: form.viewBonuses.filter(
          (vb) => vb.views > 0 && vb.bonus > 0,
        ),
      };

      const res = await fetch("/api/brand/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Failed to create campaign");
      }

      onCreated();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create campaign",
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      className="overflow-hidden"
    >
      <GlassCard className="mb-8" glowColor="primary">
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold text-themed">
              New Campaign
            </h3>
            <button
              type="button"
              onClick={onCancel}
              className="text-themed-muted hover:text-themed"
            >
              <X size={20} />
            </button>
          </div>

          {/* Name */}
          <div>
            <label className="block text-sm font-medium text-themed-muted mb-1.5">
              Campaign Name <span className="text-red-400">*</span>
            </label>
            <Input
              placeholder="Summer Launch 2026"
              value={form.name}
              onChange={(e) => updateField("name", e.target.value)}
              error={error && !form.name.trim() ? "Name is required" : undefined}
            />
          </div>

          {/* Description */}
          <div>
            <label className="block text-sm font-medium text-themed-muted mb-1.5">
              Description
            </label>
            <textarea
              placeholder="Describe the campaign goals, target audience, content guidelines..."
              value={form.description}
              onChange={(e) => updateField("description", e.target.value)}
              rows={3}
              className="glass-input w-full resize-none rounded-xl px-4 py-3 text-sm"
            />
          </div>

          {/* Color */}
          <div>
            <label className="flex items-center gap-1.5 text-sm font-medium text-themed-muted mb-2">
              <Palette size={14} />
              Color
            </label>
            <div className="flex flex-wrap gap-2">
              {COLOR_OPTIONS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => updateField("color", c)}
                  className="relative h-8 w-8 rounded-full transition-transform hover:scale-110"
                  style={{ backgroundColor: c }}
                >
                  {form.color === c && (
                    <Check
                      size={16}
                      className="absolute inset-0 m-auto text-white drop-shadow"
                    />
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* Payment per video */}
          <div>
            <label className="block text-sm font-medium text-themed-muted mb-1.5">
              Base Pay per Video ($)
            </label>
            <Input
              type="number"
              min={0}
              step={0.01}
              placeholder="0.00"
              value={form.paymentPerVideo ?? ""}
              onChange={(e) =>
                updateField(
                  "paymentPerVideo",
                  e.target.value ? parseFloat(e.target.value) : null,
                )
              }
            />
          </div>

          {/* View tier bonuses */}
          <div>
            <label className="block text-sm font-medium text-themed-muted mb-2">
              View Tier Bonuses
            </label>
            <div className="flex flex-col gap-2">
              {form.viewBonuses.map((vb, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={0}
                    placeholder="Views threshold"
                    value={vb.views || ""}
                    onChange={(e) =>
                      updateBonus(i, "views", parseInt(e.target.value) || 0)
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
                      updateBonus(i, "bonus", parseFloat(e.target.value) || 0)
                    }
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => removeBonus(i)}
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

          {/* Error */}
          {error && (
            <p className="rounded-lg bg-red-500/10 px-4 py-2 text-sm text-red-400">
              {error}
            </p>
          )}

          {/* Submit */}
          <div className="flex items-center gap-3 pt-1">
            <Button type="submit" isLoading={submitting}>
              Create Campaign
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </form>
      </GlassCard>
    </motion.div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function BrandCampaignsPage() {
  const [campaigns, setCampaigns] = useState<BrandCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const fetchCampaigns = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/brand/campaigns");

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Failed to load campaigns");
      }

      const data: BrandCampaign[] = await res.json();
      setCampaigns(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load campaigns",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCampaigns();
  }, [fetchCampaigns]);

  const handleCreated = () => {
    setShowCreate(false);
    fetchCampaigns();
  };

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      {/* Header */}
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold text-themed">Campaigns</h1>
          <p className="mt-1 text-sm text-themed-muted">
            Create and manage your brand campaigns, invite creators, and track
            performance.
          </p>
        </div>
        <Button
          onClick={() => setShowCreate((prev) => !prev)}
          className="self-start"
        >
          {showCreate ? (
            <>
              <ChevronUp size={16} className="mr-1.5" />
              Close
            </>
          ) : (
            <>
              <Plus size={16} className="mr-1.5" />
              New Campaign
            </>
          )}
        </Button>
      </div>

      {/* Create form */}
      <AnimatePresence>
        {showCreate && (
          <CreateCampaignForm
            onCreated={handleCreated}
            onCancel={() => setShowCreate(false)}
          />
        )}
      </AnimatePresence>

      {/* Loading */}
      {loading && (
        <div className="flex items-center justify-center py-24">
          <Spinner size="lg" />
        </div>
      )}

      {/* Error */}
      {!loading && error && (
        <GlassCard className="text-center">
          <p className="text-red-400 mb-4">{error}</p>
          <Button variant="secondary" onClick={fetchCampaigns}>
            Retry
          </Button>
        </GlassCard>
      )}

      {/* Empty state */}
      {!loading && !error && campaigns.length === 0 && (
        <GlassCard className="text-center py-16">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-cyan-500/10">
            <FileVideo size={28} className="text-cyan-400" />
          </div>
          <h2 className="text-xl font-semibold text-themed mb-2">
            No campaigns yet
          </h2>
          <p className="text-sm text-themed-muted mb-6">
            Create your first campaign to start inviting creators and tracking
            content.
          </p>
          <Button onClick={() => setShowCreate(true)}>
            <Plus size={16} className="mr-1.5" />
            Create Campaign
          </Button>
        </GlassCard>
      )}

      {/* Campaign grid */}
      {!loading && !error && campaigns.length > 0 && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
          {campaigns.map((campaign, i) => (
            <CampaignCard key={campaign.id} campaign={campaign} index={i} />
          ))}
        </div>
      )}
    </div>
  );
}
