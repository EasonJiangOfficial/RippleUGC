"use client";

import { useMemo } from "react";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export interface WorkspacePeriodTabsProps {
  value: WorkspacePeriod;
  onChange: (period: WorkspacePeriod) => void;
  className?: string;
}

/** The period switcher. The bar itself is `components/ui/Tabs` (plan unit 0.5);
 *  this keeps only the period list, which is the part that is not generic. */
export function WorkspacePeriodTabs({
  value,
  onChange,
  className,
}: WorkspacePeriodTabsProps) {
  // Outside `EditorLocaleProvider` (the VA dashboard, the org-leader team
  // views) this resolves to the English translator, so those callers keep the
  // exact three labels they had.
  const t = useEditorT("workspace");
  const periods = useMemo<readonly TabItem<WorkspacePeriod>[]>(
    () => [
      { id: "7d", label: t("dashboard.period.7d") },
      { id: "30d", label: t("dashboard.period.30d") },
      { id: "90d", label: t("dashboard.period.90d") },
    ],
    [t],
  );
  return (
    <Tabs
      items={periods}
      value={value}
      onChange={onChange}
      variant="segmented"
      label={t("dashboard.period.label")}
      className={className}
    />
  );
}
