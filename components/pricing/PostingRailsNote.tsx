"use client";

import { InfoTip } from "@/components/ui/InfoTip";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export const DECIDE_POSTING_OPTIONS_SUMMARY =
  "You have two posting options. Normal posting does not use phones and is free on every plan, but it requires accounts that are already warmed up. " +
  "Ripple phone posting is the hands-on option: our team warms up your accounts and posts for you on real phones. " +
  "Credits apply only to phone posting and editing.";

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
      <InfoTip label={t("plan.railsTipLabel")}>{t("plan.railsSummary")}</InfoTip>
    </p>
  );
}
