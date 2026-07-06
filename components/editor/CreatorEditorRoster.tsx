"use client";

/**
 * Creator-facing editor transparency on the post planner — shows each org
 * editor's pending queue + avg edit time, and lets the creator pick a preferred
 * editor. MONEY-FREE.
 */
import { useCallback, useEffect, useState } from "react";
import { Check, Clock, Film, Scissors, Star } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { formatDurationMs } from "@/components/workspace/dashboard/format";

interface EditorRow {
  userId: string;
  name: string | null;
  email: string;
  pendingEdits: number;
  yourPendingEdits: number;
  avgEditMs: number | null;
  assignedToYou: boolean;
  isPreferred: boolean;
}

interface OrgRoster {
  orgId: string;
  orgName: string | null;
  preferredEditorUserId: string | null;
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
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const pickEditor = async (orgId: string, editorUserId: string) => {
    setSaving(`${orgId}:${editorUserId}`);
    setError(null);
    try {
      const res = await fetch("/api/creator/preferred-editor", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId, editorUserId }),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => ({}));
        throw new Error(payload.error ?? "Could not save preference");
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save preference");
    } finally {
      setSaving(null);
    }
  };

  if (!loaded) return null;
  if (!orgs || orgs.length === 0) return null;

  return (
    <div className="space-y-4">
      {orgs.map((org) => (
        <GlassCard key={org.orgId}>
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
              Queue + avg edit time (30d) — pick who you prefer
            </p>
          </div>

          {error ? (
            <p className="mb-3 text-xs text-[var(--color-danger)]">{error}</p>
          ) : null}

          <ul className="space-y-2">
            {org.editors.map((editor) => {
              const busy = saving === `${org.orgId}:${editor.userId}`;
              const label = editor.name ?? editor.email;
              return (
                <li
                  key={editor.userId}
                  className={`flex flex-wrap items-center gap-3 rounded-xl border px-3 py-3 transition ${
                    editor.isPreferred
                      ? "border-[var(--color-primary)]/40 bg-[var(--color-primary)]/5"
                      : "border-themed surface-secondary"
                  }`}
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-xs font-semibold text-themed">
                    {initials(editor.name, editor.email)}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-themed">
                        {label}
                      </span>
                      {editor.isPreferred ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-primary)]/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-primary)]">
                          <Star className="h-3 w-3 fill-current" />
                          Preferred
                        </span>
                      ) : null}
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

                  {!editor.isPreferred ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void pickEditor(org.orgId, editor.userId)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-50"
                    >
                      {busy ? <Spinner size="sm" /> : <Check className="h-3.5 w-3.5" />}
                      Prefer this editor
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </GlassCard>
      ))}
    </div>
  );
}
