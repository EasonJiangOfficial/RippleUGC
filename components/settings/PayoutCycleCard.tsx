"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * Payout-cycle cadence card (brand facet only). Extracted verbatim from
 * app/brand/settings/page.tsx so the unified settings page (feature #71) keeps
 * the brand facet group under the file-size budget. Self-contained: reads/writes
 * Campaign.payCycleFrequency (+ payCycleAnchorDays for "Specific days") via the
 * existing /api/brand/campaign endpoint — no new endpoint, no schema change, same
 * request shapes as before.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import {
  cadenceEnumToLabel,
  cadenceLabelToEnum,
  PAYOUT_CADENCE_LABELS,
  type PayoutCadenceLabel,
} from "@/lib/payout-cadence";
import { DaysOfMonthPicker } from "@/components/brand/DaysOfMonthPicker";
import { CalendarClock, Save } from "lucide-react";

interface CampaignCadenceShape {
  payCycleFrequency?: string | null;
  payCycleAnchorDays?: number[] | null;
}

export function PayoutCycleCard() {
  const toast = useToast();
  const [payoutCadence, setPayoutCadence] =
    useState<PayoutCadenceLabel>("Monthly");
  const [anchorDays, setAnchorDays] = useState<number[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/brand/campaign")
      .then((r) => (r.ok ? safeJson<CampaignCadenceShape>(r) : null))
      .then((campaign) => {
        if (cancelled || !campaign) return;
        setPayoutCadence(cadenceEnumToLabel(campaign.payCycleFrequency));
        setAnchorDays(
          Array.isArray(campaign.payCycleAnchorDays)
            ? [...campaign.payCycleAnchorDays].sort((a, b) => a - b)
            : [],
        );
      })
      .catch(() => {
        /* leave the Monthly default; the save path still works */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    const isDaysOfMonth = payoutCadence === "Specific days";
    if (isDaysOfMonth && anchorDays.length === 0) {
      toast.error("Pick at least one pay day of the month");
      return;
    }
    setIsSaving(true);
    try {
      // Map the friendly label to the Campaign.payCycleFrequency enum and
      // persist via the existing campaign PATCH (no new endpoint, no schema
      // change). The brand's single campaign drives autoCreatePayCycles.
      // For "Specific days" we also send the chosen days-of-month.
      const res = await fetch("/api/brand/campaign", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payCycleFrequency: cadenceLabelToEnum(payoutCadence),
          ...(isDaysOfMonth ? { payCycleAnchorDays: anchorDays } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const campaign = (await res.json()) as CampaignCadenceShape;
      setPayoutCadence(cadenceEnumToLabel(campaign.payCycleFrequency));
      if (Array.isArray(campaign.payCycleAnchorDays)) {
        setAnchorDays([...campaign.payCycleAnchorDays].sort((a, b) => a - b));
      }
      toast.success("Payout cycle saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save payout cycle";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <CalendarClock className="h-5 w-5 text-[var(--link)]" />
        <h2 className="text-base font-semibold text-themed">Payout Cycle</h2>
      </div>

      <div className="space-y-4">
        <div>
          <label className="text-sm text-themed-muted mb-1.5 block">
            How often creators are paid
          </label>
          <Select value={payoutCadence || "__empty__"} onValueChange={(v) =>
              setPayoutCadence(v as PayoutCadenceLabel)}>
            <SelectTrigger className="glass-input w-full px-4 py-2.5 text-sm rounded-xl sm:max-w-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>

            {PAYOUT_CADENCE_LABELS.map((label) => (
              <SelectItem key={label} value={label}>
                {label}
              </SelectItem>
            ))}
                      </SelectContent>
          </Select>
          <p className="mt-1.5 text-xs text-themed-dim">
            Pay cycles automatically aggregate each creator&apos;s earnings into a
            payout on this schedule.
          </p>
        </div>

        {payoutCadence === "Specific days" && (
          <DaysOfMonthPicker value={anchorDays} onChange={setAnchorDays} />
        )}

        <div className="pt-1">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Payout Cycle
          </Button>
        </div>
      </div>
    </Card>
  );
}
