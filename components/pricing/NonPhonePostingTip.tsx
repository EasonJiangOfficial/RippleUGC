"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import { PLAN_RAILS_TIP } from "@/lib/plan-features";

export function NonPhonePostingTip() {
  return (
    <InfoTip label="About phone vs non-phone posting">{PLAN_RAILS_TIP}</InfoTip>
  );
}
