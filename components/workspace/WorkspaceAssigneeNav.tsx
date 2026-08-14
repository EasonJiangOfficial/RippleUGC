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
  /**
   * Optional visibility gate evaluated against the SAME `listEndpoint`
   * response the row list itself comes from — no second fetch. Omitted
   * (every non-editor caller today) means always visible, unchanged from
   * before this prop existed. When provided, the block renders NOTHING
   * (not an empty list) until the fetch resolves and the predicate is true —
   * fail-closed, so a slow/errored fetch never flashes content that should
   * have stayed hidden.
   */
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
  // No gate ⇒ visible immediately (byte-identical to every pre-existing
  // caller). A gate ⇒ hidden until the fetch proves it should show.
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
        // Fail-closed: an errored fetch never confirmed the gate, so a
        // gated block stays hidden rather than risk showing on bad data.
        if (shouldShow) setVisible(false);
        setAssignees([]);
      });
    return () => {
      active = false;
    };
  }, [listEndpoint, responseKey, shouldShow]);

  if (!visible) return null;

  const sectionActive =
    assignees?.some((a) => {
      const href = hrefFor(a.id);
      return pathname === href || pathname.startsWith(`${href}/`);
    }) ?? false;

  return (
    <div className="space-y-1">
      {/* ⚠️ The type-scale utility (`text-micro`, `text-body-sm`, …) is set on a
          plain-literal className, NEVER inside the same `cn()` call as a colour
          class. `cn` is twMerge, which is not configured with this project's
          custom `fontSize` scale, so it reads `text-micro` as a COLOUR and a
          later `text-themed-muted` deletes it outright. See the unit report —
          the root fix belongs in `lib/utils.ts`. */}
      <div
        className={cn(
          "flex items-center gap-x-2.5 px-2.5 py-1.5",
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
        <span className="font-mono text-micro uppercase">{sectionLabel}</span>
      </div>

      {/* The tree spine is a hairline — decorative structure, not an edge a
          user has to find. Selection is what carries weight: the `sel` tint
          plus a 2px Klein inset edge, per the spec's selection idiom. */}
      <div className="ml-3 border-l border-[var(--hairline)] pl-2">
        {assignees === null ? (
          <p className="px-2 py-1 text-body-sm text-themed-dim">Loading…</p>
        ) : assignees.length === 0 ? (
          <p className="px-2 py-1 text-body-sm text-themed-dim">None assigned</p>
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
                  "block truncate px-2 py-1 transition-colors duration-state ease-state",
                  isActive
                    ? "bg-[var(--sel)] font-medium text-[var(--link)] shadow-[inset_2px_0_0_var(--color-primary)]"
                    : "text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed",
                )}
                title={labelFor(row)}
              >
                <span className="text-body-sm">{labelFor(row)}</span>
              </Link>
            );
          })
        )}
      </div>
    </div>
  );
}
