"use client";

/**
 * Creator-facing editor transparency on /settings. Read-only view of each
 * org editor's queue depth and avg edit time. MONEY-FREE.
 *
 * Editors are assigned by leaders; creators do NOT pick their editor here.
 * Renders nothing until the roster loads, and nothing when the creator has
 * no org editors (solo accounts stay clean).
 */
import { useCallback, useEffect, useState } from "react";
import { Clock, Film, Scissors } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { formatDurationMs } from "@/components/workspace/dashboard/format";

interface EditorRow {
  userId: string;
  name: string | null;
  email: string;
  pendingEdits: number;
  yourPendingEdits: number;
  avgEditMs: number | null;
  assignedToYou: boolean;
}

interface OrgRoster {
  orgId: string;
  orgName: string | null;
  editors: EditorRow[];
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export function CreatorEditorRoster() {
  const [orgs, setOrgs] = useState<OrgRoster[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/creator/editors?period=30d");
      if (!res.ok) {
        setOrgs([]);
        return;
      }
      const data = (await res.json()) as { orgs?: OrgRoster[] };
      setOrgs(Array.isArray(data.orgs) ? data.orgs : []);
    } catch {
      setOrgs([]);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (!loaded) return null;
  if (!orgs || orgs.length === 0) return null;

  return (
    <div className="space-y-4" data-testid="creator-editor-roster">
      {orgs.map((org) => (
        <Card key={org.orgId} className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-themed pb-4">
            <div className="flex items-center gap-2.5">
              <Scissors className="h-5 w-5 text-[var(--color-primary)]" />
              <div>
                <h2 className="text-base font-semibold text-themed">
                  Your editors
                </h2>
                {org.orgName ? (
                  <p className="text-xs text-themed-muted">{org.orgName}</p>
                ) : null}
              </div>
            </div>
            <p className="text-xs text-themed-muted">
              Queue + avg edit time (30d)
            </p>
          </div>

          <ul className="space-y-2">
            {org.editors.map((editor) => {
              const label = editor.name ?? editor.email;
              return (
                <li
                  key={editor.userId}
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-themed surface-secondary px-3 py-3"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-xs font-semibold text-themed">
                    {initials(editor.name, editor.email)}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-themed">
                        {label}
                      </span>
                      {editor.assignedToYou ? (
                        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                          Assigned to you
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-xs text-themed-muted">
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Film className="h-3.5 w-3.5" />
                        {editor.pendingEdits} in queue
                      </span>
                      {editor.yourPendingEdits > 0 ? (
                        <span className="inline-flex items-center gap-1 tabular-nums text-amber-600 dark:text-amber-400">
                          {editor.yourPendingEdits} yours
                        </span>
                      ) : null}
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="h-3.5 w-3.5" />
                        {formatDurationMs(editor.avgEditMs)} avg
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ))}
    </div>
  );
}
