"use client";

/**
 * MemberStatusSettings — "Creator status" card, mounted in BOTH the brand and
 * community settings facet groups (feature: custom card statuses).
 *
 * Manages the org's MemberStatusDefinition rows via /api/org/member-statuses:
 * list, add (label + color), inline rename/recolor, delete. Deliberately
 * simple — sortOrder is insertion order (no drag-reorder); deleting a status
 * clears it from every member card via the DB's ON DELETE SET NULL.
 * Self-contained like PayoutCycleCard: own fetch, own toasts.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { cn } from "@/lib/utils";
import { Plus, Save, Tags, Trash2 } from "lucide-react";
import {
  parseStatusColor,
  type MemberStatusDefinitionPayload,
} from "@/lib/org/member-statuses";

const DEFAULT_NEW_COLOR = "#3B82F6";
const HEX_PLACEHOLDER = "#4F7DF0";

type MemberStatusOrgKind = "brand" | "community";

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const data = await res.json().catch(() => ({ error: fallback }));
  return typeof data.error === "string" ? data.error : fallback;
}

/**
 * "4F7DF0" -> "#4F7DF0". Already-prefixed or empty values pass through
 * untouched — this is ONLY the "leading #" normalization; format/length
 * validity is still `parseStatusColor`'s job (same rule the server enforces).
 */
function normalizeHexColor(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) return trimmed;
  return `#${trimmed}`;
}

/**
 * Hex-code text input + a small non-interactive swatch that live-previews
 * the entered color. Accepts input with or without a leading '#'; the
 * visible field normalizes to leading-# on blur, validity is (re)computed
 * on every keystroke via the shared `parseStatusColor` so the swatch and
 * error state track un-normalized entry too (e.g. "4F7DF0" previews green
 * before the user tabs away).
 */
function ColorHexField({
  value,
  onChange,
  ariaLabel,
  testId,
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel: string;
  testId: string;
}) {
  const normalized = normalizeHexColor(value);
  const valid = parseStatusColor(normalized).error === null;

  return (
    <div className="flex shrink-0 items-center gap-2">
      <div
        aria-hidden="true"
        data-testid={`color-swatch-${testId}`}
        className={cn(
          "h-9 w-9 shrink-0 rounded-lg",
          valid
            ? "border border-themed"
            : "border-2 border-dashed border-red-400/70 dark:border-red-500/60",
        )}
        style={valid ? { backgroundColor: normalized } : undefined}
      />
      <div className="w-28 shrink-0">
        <Input
          type="text"
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            if (value.trim().length > 0) onChange(normalizeHexColor(value));
          }}
          placeholder={HEX_PLACEHOLDER}
          maxLength={7}
          spellCheck={false}
          error={valid ? undefined : "Invalid hex color"}
          // Input's `error` prop only adds Tailwind border/ring utility
          // classes, which the shared .glass-input CSS class (same
          // cascade layer, declared later) silently outweighs — force it
          // inline so the field itself visibly reads as invalid, not just
          // the helper text below it.
          style={valid ? undefined : { borderColor: "var(--color-danger)" }}
          className="w-full"
        />
      </div>
    </div>
  );
}

function StatusRow({
  status,
  orgKind,
  onSaved,
  onDeleted,
}: {
  status: MemberStatusDefinitionPayload;
  orgKind: MemberStatusOrgKind;
  onSaved: (next: MemberStatusDefinitionPayload) => void;
  onDeleted: (id: string) => void;
}) {
  const toast = useToast();
  const [label, setLabel] = useState(status.label);
  const [color, setColor] = useState(status.color);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const normalizedColor = normalizeHexColor(color);
  const colorValid = parseStatusColor(normalizedColor).error === null;
  const dirty = label.trim() !== status.label || normalizedColor !== status.color;

  const handleSave = async () => {
    if (!colorValid) return; // Save button is disabled for this case too — belt and suspenders.
    setColor(normalizedColor);
    setIsSaving(true);
    try {
      const res = await fetch(
        `/api/org/member-statuses/${status.id}?orgKind=${orgKind}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: label.trim(), color: normalizedColor }),
        },
      );
      if (!res.ok) throw new Error(await errorMessage(res, "Failed to save"));
      const data = (await res.json()) as {
        status: MemberStatusDefinitionPayload;
      };
      onSaved(data.status);
      toast.success("Status saved");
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
        `/api/org/member-statuses/${status.id}?orgKind=${orgKind}`,
        { method: "DELETE" },
      );
      // 404 = already gone (double click / another tab) — treat as success.
      if (!res.ok && res.status !== 404) {
        throw new Error(await errorMessage(res, "Failed to delete"));
      }
      onDeleted(status.id);
      toast.success("Status deleted");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to delete");
      setIsDeleting(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      <ColorHexField
        ariaLabel={`Color for ${status.label}`}
        testId={status.id}
        value={color}
        onChange={setColor}
      />
      <Input
        aria-label={`Label for ${status.label}`}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        maxLength={40}
        className="flex-1"
      />
      {dirty && (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`Save ${status.label}`}
          isLoading={isSaving}
          disabled={isDeleting || label.trim().length === 0 || !colorValid}
          onClick={handleSave}
        >
          <Save className="h-3.5 w-3.5" />
        </Button>
      )}
      <Button
        variant="danger"
        size="sm"
        aria-label={`Delete ${status.label}`}
        isLoading={isDeleting}
        disabled={isSaving}
        onClick={handleDelete}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

export function MemberStatusSettings({
  orgKind,
}: {
  orgKind: MemberStatusOrgKind;
}) {
  const toast = useToast();
  const [statuses, setStatuses] = useState<MemberStatusDefinitionPayload[]>([]);
  const [newLabel, setNewLabel] = useState("");
  const [newColor, setNewColor] = useState(DEFAULT_NEW_COLOR);
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/org/member-statuses?orgKind=${orgKind}`)
      .then((r) =>
        r.ok
          ? safeJson<{ statuses: MemberStatusDefinitionPayload[] }>(r)
          : null,
      )
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.statuses)) {
          setStatuses(data.statuses);
        }
      })
      .catch(() => {
        /* leave the empty list; add still works */
      });
    return () => {
      cancelled = true;
    };
  }, [orgKind]);

  const normalizedNewColor = normalizeHexColor(newColor);
  const newColorValid = parseStatusColor(normalizedNewColor).error === null;

  const handleAdd = async () => {
    const label = newLabel.trim();
    if (label.length === 0) {
      toast.error("Enter a status name");
      return;
    }
    if (!newColorValid) {
      toast.error("Enter a valid hex color like #4F7DF0");
      return;
    }
    setNewColor(normalizedNewColor);
    setIsAdding(true);
    try {
      const res = await fetch(`/api/org/member-statuses?orgKind=${orgKind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, color: normalizedNewColor }),
      });
      if (!res.ok) throw new Error(await errorMessage(res, "Failed to add"));
      const data = (await res.json()) as {
        status: MemberStatusDefinitionPayload;
      };
      setStatuses((cur) => [...cur, data.status]);
      setNewLabel("");
      toast.success("Status added");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setIsAdding(false);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <Tags className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <div>
          <h2 className="text-base font-semibold text-themed">
            Creator status
          </h2>
          <p className="text-xs text-themed-muted">
            Custom statuses your team can set on each creator&apos;s card
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {statuses.length > 0 ? (
          <div className="space-y-2">
            {statuses.map((s) => (
              <StatusRow
                key={s.id}
                status={s}
                orgKind={orgKind}
                onSaved={(next) =>
                  setStatuses((cur) =>
                    cur.map((x) => (x.id === next.id ? next : x)),
                  )
                }
                onDeleted={(id) =>
                  setStatuses((cur) => cur.filter((x) => x.id !== id))
                }
              />
            ))}
          </div>
        ) : (
          <p className="text-sm text-themed-dim">
            No statuses yet — add one below (e.g. &quot;Onboarding&quot;,
            &quot;Active&quot;, &quot;Paused&quot;).
          </p>
        )}

        {/* Add form — label + color; sortOrder = insertion order. */}
        <div className="flex items-center gap-2 pt-1">
          <ColorHexField
            ariaLabel="New status color"
            testId="new"
            value={newColor}
            onChange={setNewColor}
          />
          <Input
            aria-label="New status name"
            placeholder="New status name"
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
