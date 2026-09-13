"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import { PLAN_RAILS_TIP } from "@/lib/plan-features";

/** Rails sentence plus the hover that names phone vs non-phone posting. */
export function PostingRailsNote({
  summary,
  className,
}: {
  readonly summary: string;
  readonly className?: string;
}) {
  return (
    <p className={className}>
      <span>{summary}</span>{" "}
      <InfoTip label="About phone vs non-phone posting">{PLAN_RAILS_TIP}</InfoTip>
    </p>
  );
}
