"use client";

/**
 * One visibility section with Creators | Members tabs.
 *
 * Page-level Settings tabs (Creator / Community / Brand) stay on
 * app/settings/page.tsx. This is a SECOND tab bar inside the org facet:
 * creator Sidebar Items vs member dashboard + member blocks.
 */
import { useState } from "react";
import { Card } from "@/components/shadcn/card";
import { OwnerOnlyBadge } from "@/components/settings/OwnerOnlyBadge";
import { SidebarItemsSettingsCard } from "@/components/settings/SidebarItemsSettingsCard";
import { MemberDashboardVisibilityCard } from "@/components/settings/MemberDashboardVisibilityCard";
import { MemberBlocksSettingsCard } from "@/components/settings/MemberBlocksSettingsCard";
import { Eye } from "lucide-react";
import { cn } from "@/lib/utils";
import type { HideableNavItem } from "@/lib/org/hideable-nav-items";

type AudienceTab = "creators" | "members";

export function AudienceVisibilityCard({
  endpoint,
  items,
  disabled = false,
  memberBlocksInert = false,
}: {
  endpoint: string;
  items: HideableNavItem[];
  disabled?: boolean;
  memberBlocksInert?: boolean;
}) {
  const [tab, setTab] = useState<AudienceTab>("creators");

  return (
    <Card className="p-5" data-testid="audience-visibility-card">
      <div className="mb-4 flex items-center gap-3 border-b border-themed pb-4">
        <Eye className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">What people see</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>

      <div
        role="tablist"
        aria-label="Creator or member visibility"
        className="mb-5 flex flex-wrap gap-1 border-b border-themed"
      >
        {(
          [
            { id: "creators", label: "Creators" },
            { id: "members", label: "Members" },
          ] as const
        ).map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`audience-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={cn(
                "min-h-11 cursor-pointer px-4 py-2.5 text-sm font-medium transition-colors",
                selected
                  ? "border-b-2 border-[var(--color-primary)] text-themed"
                  : "border-b-2 border-transparent text-themed-muted hover:text-themed",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {tab === "creators" && (
        <SidebarItemsSettingsCard
          endpoint={endpoint}
          items={items}
          disabled={disabled}
          embedded
        />
      )}
      {tab === "members" && (
        <div className="space-y-8">
          <MemberDashboardVisibilityCard
            endpoint={endpoint}
            disabled={disabled}
            embedded
          />
          <MemberBlocksSettingsCard
            endpoint={endpoint}
            disabled={disabled}
            inert={memberBlocksInert}
            embedded
          />
        </div>
      )}
    </Card>
  );
}
