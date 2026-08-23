"use client";

/**
 * TrackerPhaseSettings — "Tracker phases" card, mounted in BOTH the brand and
 * community settings facet groups (feature: creator progress tracker).
 *
 * Manages the org's TrackerPhase rows via /api/org/tracker-phases: list, add
 * (label), inline rename, delete. Deliberately simple — sortOrder is insertion
 * order (no drag-reorder); deleting a phase clears it from every member's
 * tracker via the DB's ON DELETE SET NULL. Cloned from MemberStatusSettings
 * (phases have a label only — no color). Self-contained: own fetch, own toasts.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { Plus, Save, ListChecks, Trash2 } from "lucide-react";
import type { TrackerPhasePayload } from "@/lib/org/tracker";

type TrackerOrgKind = "brand" | "community";

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => ({ error: fallback }));
  return typeof data.error === "string" ? data.error : fallback;
}

function PhaseRow({
  phase,
  orgKind,
  onSaved,
  onDeleted,
}: {
  phase: TrackerPhasePayload;
  orgKind: TrackerOrgKind;
  onSaved: (next: TrackerPhasePayload) => void;
  onDeleted: (id: string) => void;
}) {
  const toast = useToast();
  const [label, setLabel] = useState(phase.label);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const dirty = label.trim() !== phase.label;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(
        `/api/org/tracker-phases/${phase.id}?orgKind=${orgKind}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: label.trim() }),
        },
      );
      if (!res.ok) throw new Error(await errorMessage(res, "Failed to save"));
      const data = (await res.json()) as { phase: TrackerPhasePayload };
      onSaved(data.phase);
      toast.success("Phase saved");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    setIsDeleting(true);
    try {
      const res = await fetch(
        `/api/org/tracker-phases/${phase.id}?orgKind=${orgKind}`,
        { method: "DELETE" },
      );
      // 404 = already gone (double click / another tab) — treat as success.
      if (!res.ok && res.status !== 404) {
        throw new Error(await errorMessage(res, "Failed to delete"));
      }
      onDeleted(phase.id);
      toast.success("Phase deleted");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to delete");
      setIsDeleting(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        aria-label={`Label for ${phase.label}`}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={40}
        className="flex-1"
      />
      {dirty && (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Save ${phase.label}`}
          isLoading={isSaving}
          disabled={isDeleting || label.trim().length === 0}
          onClick={handleSave}
        >
          <Save className="h-3.5 w-3.5" />
        </Button>
      )}
      <Button
        variant="danger"
        size="sm"
        aria-label={`Delete ${phase.label}`}
        isLoading={isDeleting}
        disabled={isSaving}
        onClick={handleDelete}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

export function TrackerPhaseSettings({
  orgKind,
}: {
  orgKind: TrackerOrgKind;
}) {
  const toast = useToast();
  const [phases, setPhases] = useState<TrackerPhasePayload[]>([]);
  const [newLabel, setNewLabel] = useState("");
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/org/tracker-phases?orgKind=${orgKind}`)
      .then((r) =>
        r.ok ? safeJson<{ phases: TrackerPhasePayload[] }>(r) : null,
      )
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.phases)) {
          setPhases(data.phases);
        }
      })
      .catch(() => {
        /* leave the empty list; add still works */
      });
    return () => {
      cancelled = true;
    };
  }, [orgKind]);

  const handleAdd = async () => {
    const label = newLabel.trim();
    if (label.length === 0) {
      toast.error("Enter a phase name");
      return;
    }
    setIsAdding(true);
    try {
      const res = await fetch(`/api/org/tracker-phases?orgKind=${orgKind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      if (!res.ok) throw new Error(await errorMessage(res, "Failed to add"));
      const data = (await res.json()) as { phase: TrackerPhasePayload };
      setPhases((cur) => [...cur, data.phase]);
      setNewLabel("");
      toast.success("Phase added");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <ListChecks className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <div>
          <h2 className="text-base font-semibold text-themed">Tracker phases</h2>
          <p className="text-xs text-themed-muted">
            The phases your team can set on each creator&apos;s progress tracker
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {phases.length > 0 ? (
          <div className="space-y-2">
            {phases.map((p) => (
              <PhaseRow
                key={p.id}
                phase={p}
                orgKind={orgKind}
                onSaved={(next) =>
                  setPhases((cur) =>
                    cur.map((x) => (x.id === next.id ? next : x)),
                  )
                }
                onDeleted={(id) =>
                  setPhases((cur) => cur.filter((x) => x.id !== id))
                }
              />
            ))}
          </div>
        ) : (
          <p className="text-sm text-themed-dim">
            No phases yet — add one below (e.g. &quot;Onboarding&quot;,
            &quot;Ramping&quot;, &quot;Scaling&quot;).
          </p>
        )}

        {/* Add form — label only; sortOrder = insertion order. */}
        <div className="flex items-center gap-2 pt-1">
          <Input
            aria-label="New phase name"
            placeholder="New phase name"
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            maxLength={40}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAdd();
              }
            }}
            className="flex-1"
          />
          {/* shrink-0: the label is `whitespace-nowrap`, so flex shrinking this
              button beside the flex-1 Input clipped it (9px at 390) instead of
              reflowing it. The Input gives up the width instead. */}
          <Button
            variant="primary"
            size="sm"
            className="shrink-0"
            isLoading={isAdding}
            onClick={handleAdd}
          >
            <Plus className="h-4 w-4 mr-1 shrink-0" />
            Add
          </Button>
        </div>
      </div>
    </Card>
  );
}
