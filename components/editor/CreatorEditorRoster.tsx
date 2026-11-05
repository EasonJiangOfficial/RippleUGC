"use client";

/**
 * Creator-facing editor transparency on the post planner — read-only view of
 * each org editor's queue depth and avg edit time. MONEY-FREE.
 *
 * Editors are assigned by leaders; creators do NOT pick their editor here.
 *
 * V2.1 (Signal · Grid · Klein): a flat `surface-card` per org with a hairline
 * rule under its head, `ui/Avatar` for the identity plate (this file held one
 * of the eleven verbatim copies of `initials()` that primitive replaced), and
 * every figure — queue depth, "yours", avg edit time — in Inter (no mono, owner 2026-11-04)
 * with tabular numerals so the column stays aligned row to row.
 */
import { useCallback, useEffect, useState } from "react";
import { Clock, Film, Scissors } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { formatDurationMs } from "@/components/workspace/dashboard/format";
import { Button } from "@/components/ui/Button";
import { useSendClipsAccess } from "@/components/posts/SendClipsAccess";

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

export function CreatorEditorRoster({
  onStartUpload,
}: {
  readonly onStartUpload?: () => void;
}) {
  const sendClips = useSendClipsAccess();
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
        <section key={org.orgId} className="surface-card p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--hairline)] pb-4">
            <div className="flex items-center gap-2.5">
              <Scissors className="mt-0.5 shrink-0 h-4 w-4 text-themed-dim" />
              <div>
                <h2 className="text-body-sm text-themed">
                  Your editors
                </h2>
                {org.orgName ? (
                  <p className="text-body-sm text-themed-muted">{org.orgName}</p>
                ) : null}
              </div>
            </div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
              Queue + avg edit time (30d)
            </p>
          </div>

          {/* HIDDEN, never disabled, when the creator has no assigned editor
              (owner 2026-08-21). `sendClips.allowed` is `canUseEditing`, which
              since that date is exactly "an EditorAssignment row exists", so
              this one condition covers it. The old greyed-out button carried
              `SEND_CLIPS_UPGRADE_TOOLTIP`, which was also the WRONG advice:
              buying Pro no longer opens this.

              ⚠️ This component is not mounted anywhere today — the guard test
              __tests__/components/editor-controls-placement.guard.test.ts pins
              it off /posts/create. The fix lands anyway so remounting it
              cannot re-introduce the defect. */}
          {onStartUpload && sendClips.status === "ready" && sendClips.allowed ? (
            <div className="mb-4">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={onStartUpload}
                data-testid="planner-send-clips-cta"
              >
                {sendClips.label}
              </Button>
            </div>
          ) : null}

          <ul className="space-y-2">
            {org.editors.map((editor) => {
              const label = editor.name ?? editor.email;
              return (
                <li
                  key={editor.userId}
                  className="surface-secondary flex flex-wrap items-center gap-3 border border-[var(--hairline)] px-3 py-3"
                >
                  <Avatar name={editor.name} fallback={editor.email} size={40} />

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-body-sm font-medium text-themed">
                        {label}
                      </span>
                      {editor.assignedToYou ? (
                        <span className="rounded-full bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-success)]">
                          Assigned to you
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Film className="h-3.5 w-3.5" aria-hidden="true" />
                        {editor.pendingEdits} in queue
                      </span>
                      {editor.yourPendingEdits > 0 ? (
                        <span className="inline-flex items-center gap-1 tabular-nums text-[var(--color-warning)]">
                          {editor.yourPendingEdits} yours
                        </span>
                      ) : null}
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                        {formatDurationMs(editor.avgEditMs)} avg
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
