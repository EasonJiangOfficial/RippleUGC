"use client";

/**
 * Leader-dashboard "Editor productivity" section — per-editor videos edited +
 * average edit time. Visible to the OWNER + MANAGERS only (the backing endpoint
 * `/api/community/editor-productivity` is `requireOrgLeader`-gated). Hides
 * itself when the org has no editors (empty payload → render nothing), like the
 * roadmap overview.
 *
 * MONEY-FREE: the payload is productivity-only (counts + durations); there is no
 * earnings field to render here.
 */
import { useEffect, useState } from "react";
import { Scissors, Clock } from "lucide-react";
import { Card } from "@/components/shadcn/card";

interface EditorRow {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  videosEdited: number;
  avgEditMs: number | null;
}

/** Human "2h 15m" / "8m" / "45s" from a duration in ms; `—` when null. */
function formatDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "—";
  const totalMin = Math.round(ms / 60000);
  if (totalMin < 1) return `${Math.round(ms / 1000)}s`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export function EditorProductivitySection() {
  const [editors, setEditors] = useState<EditorRow[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/community/editor-productivity")
      .then((r) => (r.ok ? r.json() : { editors: [] }))
      .then((d) => {
        if (active) setEditors(Array.isArray(d.editors) ? d.editors : []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // No editors on this org → nothing to show.
  if (!loaded || !editors || editors.length === 0) return null;

  const totalEdited = editors.reduce((n, e) => n + e.videosEdited, 0);

  return (
    <Card className="p-5" data-dashboard-card="editorProductivity">
      <div className="mb-4 flex items-center justify-between gap-3 border-b border-themed pb-4">
        <div className="flex items-center gap-3">
          <Scissors className="h-5 w-5 text-[var(--color-primary)]" />
          <h2 className="text-base font-semibold text-themed">
            Editor productivity
          </h2>
        </div>
        <span className="text-xs text-themed-muted">
          {totalEdited} video{totalEdited === 1 ? "" : "s"} edited
        </span>
      </div>

      <ul className="space-y-2">
        {editors.map((e) => (
          <li
            key={e.userId}
            className="flex items-center gap-3 rounded-lg surface-secondary px-3 py-2.5"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-xs font-semibold text-themed">
              {initials(e.name, e.email)}
            </div>
            <span className="min-w-0 flex-1 truncate text-sm text-themed">
              {e.name ?? e.email}
            </span>
            <span className="inline-flex items-center gap-1 text-xs tabular-nums text-themed-muted">
              <Clock className="h-3.5 w-3.5" />
              {formatDuration(e.avgEditMs)} avg
            </span>
            <span className="text-sm font-semibold tabular-nums text-themed">
              {e.videosEdited}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
