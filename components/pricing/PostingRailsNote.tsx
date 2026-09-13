"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import { PLAN_RAILS_TIP } from "@/lib/plan-features";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/** Rails sentence plus the hover that names phone vs non-phone posting. */
export function PostingRailsNote({
  summary,
  className,
}: {
  readonly summary: string;
  readonly className?: string;
}) {
  const t = useEditorT("landing");
  return (
    <p className={className}>
      <span>{summary}</span>{" "}
      <InfoTip label={t("plan.railsTipLabel")}>{PLAN_RAILS_TIP}</InfoTip>
    </p>
  );
}
