"use client";

/**
 * ApprovalModeCard — brand control for Auto Feedback (pre-publish approval).
 *
 * Force-enables approval for the brand's (brand-sponsored) campaign and picks
 * the destination mode, wired to PATCH /api/brand/campaign
 * ({ requireApproval, approvalMode }). When approval is ON, every creator
 * posting to this campaign is routed through approval before publishing (the
 * creator can't opt out). When OFF, the mode is forced back to NONE so the API
 * stays consistent.
 *
 * Brand-managed campaigns ONLY — the /brand/* layout already bounces COMMUNITY
 * orgs, and the PATCH route re-rejects a COMMUNITY org server-side.
 *
 * Design system: GlassCard + themed tokens + the canonical Toggle. The mode
 * selector is a themed segmented control — no raw white panels, dark-mode-correct.
 */

import { useEffect, useState } from "react";
import { ShieldCheck, MonitorCheck, MessageSquare, Hash, Save } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";

export type ApprovalMode = "NONE" | "ON_SITE" | "DISCORD" | "SLACK";

interface CampaignApprovalResponse {
  requireApproval?: boolean | null;
  approvalMode?: string | null;
}

const MODE_OPTIONS: ReadonlyArray<{
  value: Exclude<ApprovalMode, "NONE">;
  label: string;
  icon: typeof MonitorCheck;
  blurb: string;
}> = [
  {
    value: "ON_SITE",
    label: "On-site",
    icon: MonitorCheck,
    blurb: "Review held posts right here in the Approvals queue.",
  },
  {
    value: "DISCORD",
    label: "Discord",
    icon: MessageSquare,
    blurb: "Held posts are sent to your Discord channels with Approve / Reject buttons.",
  },
  {
    value: "SLACK",
    label: "Slack",
    icon: Hash,
    blurb: "Held posts are sent to your Slack channels with Approve / Reject buttons.",
  },
];

function coerceMode(raw: string | null | undefined): ApprovalMode {
  if (raw === "ON_SITE" || raw === "DISCORD" || raw === "SLACK") return raw;
  return "NONE";
}

export function ApprovalModeCard() {
  const toast = useToast();
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const [requireApproval, setRequireApproval] = useState(false);
  // Selected mode while the toggle is ON. Defaults to ON_SITE so enabling
  // approval has a sensible destination even before the brand picks one.
  const [mode, setMode] = useState<Exclude<ApprovalMode, "NONE">>("ON_SITE");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/brand/campaign", { cache: "no-store" });
        if (!res.ok) throw new Error("load failed");
        const data = (await res.json()) as CampaignApprovalResponse;
        if (cancelled) return;
        const enabled = data.requireApproval === true;
        const loadedMode = coerceMode(data.approvalMode);
        setRequireApproval(enabled);
        setMode(loadedMode === "NONE" ? "ON_SITE" : loadedMode);
      } catch {
        if (!cancelled) toast.error("Failed to load approval settings");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      // When approval is OFF, force the mode to NONE so the campaign is
      // consistent (no stale ON_SITE/DISCORD/SLACK lingering behind a disabled
      // toggle). When ON, persist the selected destination.
      const approvalMode: ApprovalMode = requireApproval ? mode : "NONE";
      const res = await fetch("/api/brand/campaign", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requireApproval, approvalMode }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const msg =
          typeof data?.error === "string"
            ? data.error
            : "Failed to save approval settings";
        throw new Error(msg);
      }
      const data = (await res.json()) as CampaignApprovalResponse;
      const enabled = data.requireApproval === true;
      const savedMode = coerceMode(data.approvalMode);
      setRequireApproval(enabled);
      setMode(savedMode === "NONE" ? "ON_SITE" : savedMode);
      toast.success("Approval settings saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <GlassCard>
        <div className="flex h-24 items-center justify-center">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard>
      <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
        <ShieldCheck className="h-5 w-5 text-[var(--color-success)]" />
        <h2 className="text-base font-semibold text-themed">Post Approval</h2>
      </div>

      <div className="space-y-5">
        <Toggle
          checked={requireApproval}
          onChange={setRequireApproval}
          tone="emerald"
          testId="require-approval-toggle"
          label="Require approval before publishing"
          description="When on, every creator posting to your UGC deal is held for your review before it publishes. Creators on this UGC deal can't opt out."
        />

        {requireApproval && (
          <div data-testid="approval-mode-picker">
            <label className="mb-2 block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
              Where do you want to review held posts?
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {MODE_OPTIONS.map((opt) => {
                const active = mode === opt.value;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-testid={`approval-mode-${opt.value}`}
                    aria-pressed={active}
                    onClick={() => setMode(opt.value)}
                    // Selection is a Klein job: the `sel` tint plus a 2px
                    // inset accent edge — the same selected-row treatment the
                    // spec gives tables. No tinted fill, no rounded chip.
                    className={`flex items-center gap-2 border px-3 py-2.5 text-body-sm font-medium transition-colors duration-state ease-state ${
                      active
                        ? "border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                        : "border-themed text-themed-muted hover:text-themed hover:bg-themed-hover"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-body-sm text-themed-dim">
              {MODE_OPTIONS.find((o) => o.value === mode)?.blurb}
              {(mode === "DISCORD" || mode === "SLACK") &&
                " Connect a workspace and map creators to channels in Messaging below. Held posts still appear in the on-site queue as a backstop."}
            </p>
          </div>
        )}

        <div className="pt-1">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Approval Settings
          </Button>
        </div>
      </div>
    </GlassCard>
  );
}
