"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import { PLAN_RAILS_TIP } from "@/lib/plan-features";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export function NonPhonePostingTip() {
  const t = useEditorT("landing");
  return (
    <InfoTip label={t("plan.railsTipLabel")}>{PLAN_RAILS_TIP}</InfoTip>
  );
}
