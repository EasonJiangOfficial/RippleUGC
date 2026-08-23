"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Users } from "lucide-react";
import { cn } from "@/lib/utils";

export interface WorkspaceAssigneeRow {
  id: string;
  name: string | null;
  email: string;
}

export interface WorkspaceAssigneeNavConfig {
  sectionLabel: string;
  listEndpoint: string;
  responseKey: string;
  hrefFor: (id: string) => string;
  onNavigate?: () => void;
  shouldShow?: (json: Record<string, unknown>) => boolean;
}

function labelFor(row: WorkspaceAssigneeRow): string {
  return (row.name ?? row.email).trim() || row.email;
}

export function WorkspaceAssigneeNav({
  sectionLabel,
  listEndpoint,
  responseKey,
  hrefFor,
  onNavigate,
  shouldShow,
}: WorkspaceAssigneeNavConfig) {
  const pathname = usePathname();
  const [assignees, setAssignees] = useState<WorkspaceAssigneeRow[] | null>(null);
  const [visible, setVisible] = useState(!shouldShow);

  useEffect(() => {
    let active = true;
    fetch(listEndpoint)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then((json) => {
        if (!active) return;
        if (shouldShow) setVisible(shouldShow(json));
        const rows = (json[responseKey] ?? []) as WorkspaceAssigneeRow[];
        setAssignees(
          [...rows].sort((a, b) =>
            labelFor(a).localeCompare(labelFor(b), undefined, {
              sensitivity: "base",
            }),
          ),
        );
      })
      .catch(() => {
        if (!active) return;
        if (shouldShow) setVisible(false);
        setAssignees([]);
      });
    return () => {
      active = false;
    };
  }, [listEndpoint, responseKey, shouldShow]);

  const sectionActive =
    assignees?.some((a) => {
      const href = hrefFor(a.id);
      return pathname === href || pathname.startsWith(`${href}/`);
    }) ?? false;

  if (!visible) return null;

  return (
    <div className="space-y-1">
      <div
        className={cn(
          "flex items-center gap-x-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium",
          sectionActive ? "text-themed" : "text-themed-muted",
        )}
      >
        <Users
          className={cn(
            "h-[18px] w-[18px] shrink-0",
            sectionActive ? "text-themed" : "text-themed-dim",
          )}
          aria-hidden="true"
        />
        <span>{sectionLabel}</span>
      </div>

      <div className="ml-3 space-y-0.5 border-l border-themed pl-2">
        {assignees === null ? (
          <p className="px-2 py-1 text-xs text-themed-dim">Loading…</p>
        ) : assignees.length === 0 ? (
          <p className="px-2 py-1 text-xs text-themed-dim">None assigned</p>
        ) : (
          assignees.map((row) => {
            const href = hrefFor(row.id);
            const isActive =
              pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={row.id}
                href={href}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "block truncate rounded-md px-2 py-1 text-xs font-medium transition-colors",
                  isActive
                    ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                    : "text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed",
                )}
                title={labelFor(row)}
              >
                {labelFor(row)}
              </Link>
            );
          })
        )}
      </div>
    </div>
  );
}
