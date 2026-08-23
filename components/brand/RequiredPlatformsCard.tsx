"use client";

/**
 * RequiredPlatformsCard — brand control for "Required platforms" (owner
 * request 2026-07-22, verbatim: "On the brand side they should be able to
 * set required platforms as well whether it's Instagram, TikTok, YouTube, or
 * Facebook reels.").
 *
 * A compact chip picker over the four supported platforms, wired to
 * PATCH /api/brand/campaign ({ requiredPlatforms }) — same singleton-campaign
 * endpoint ApprovalModeCard and PayoutCycleCard already use, so this sits in
 * the same settings surface family. Empty selection (default) = no
 * requirement, today's behavior unchanged.
 *
 * VISIBILITY-ONLY enforcement downstream: the join flow, a persistent
 * creator-side nudge, and forced-on Auto Poster destination checkboxes all
 * read this set — none of them hard-block, and NONE of them touch pay
 * eligibility (see lib/campaign/required-platforms.ts).
 */

import { useEffect, useState } from "react";
import { Radio, Save } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import {
  PLATFORM_LABELS,
  REQUIRED_PLATFORM_OPTIONS,
  type RequiredPlatform,
} from "@/lib/campaign/required-platforms";

interface CampaignRequiredPlatformsResponse {
  requiredPlatforms?: unknown;
}

/** Narrow an API payload's requiredPlatforms down to known enum values. */
function coerceRequiredPlatforms(raw: unknown): RequiredPlatform[] {
  if (!Array.isArray(raw)) return [];
  return REQUIRED_PLATFORM_OPTIONS.filter((p) => raw.includes(p));
}

export function RequiredPlatformsCard() {
  const toast = useToast();
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [selected, setSelected] = useState<RequiredPlatform[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/brand/campaign", { cache: "no-store" });
        if (!res.ok) throw new Error("load failed");
        const data = (await res.json()) as CampaignRequiredPlatformsResponse;
        if (cancelled) return;
        setSelected(coerceRequiredPlatforms(data.requiredPlatforms));
      } catch {
        if (!cancelled) toast.error("Failed to load required platforms");
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  const toggle = (platform: RequiredPlatform) => {
    setSelected((prev) =>
      prev.includes(platform)
        ? prev.filter((p) => p !== platform)
        : [...prev, platform],
    );
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const res = await fetch("/api/brand/campaign", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requiredPlatforms: selected }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const msg =
          typeof data?.error === "string"
            ? data.error
            : "Failed to save required platforms";
        throw new Error(msg);
      }
      const data = (await res.json()) as CampaignRequiredPlatformsResponse;
      setSelected(coerceRequiredPlatforms(data.requiredPlatforms));
      toast.success("Required platforms saved");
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
        <Radio className="h-5 w-5 text-[var(--color-success)]" />
        <h2 className="text-base font-semibold text-themed">Required platforms</h2>
      </div>

      <div className="space-y-4">
        <p className="text-sm text-themed-muted">
          Creators are nudged to connect and post to every required platform —
          this is a visibility prompt, not a hard block. Leave none selected
          for no requirement (today&apos;s default).
        </p>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {REQUIRED_PLATFORM_OPTIONS.map((platform) => {
            const active = selected.includes(platform);
            return (
              <button
                key={platform}
                type="button"
                data-testid={`required-platform-${platform}`}
                aria-pressed={active}
                onClick={() => toggle(platform)}
                className={`rounded-xl border px-3 py-2.5 text-sm font-medium transition-colors ${
                  active
                    ? "border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
                    : "border-themed text-themed-muted hover:text-themed hover:bg-themed-hover"
                }`}
              >
                {PLATFORM_LABELS[platform]}
              </button>
            );
          })}
        </div>

        <div className="pt-1">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Required Platforms
          </Button>
        </div>
      </div>
    </GlassCard>
  );
}
