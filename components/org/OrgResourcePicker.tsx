"use client";

/**
 * Multi-select picker for Org Resources library items — used by Course lesson
 * editor and Roadmap step builder. Full-replace semantics: `selectedIds` is the
 * complete attachment set (order preserved).
 */
import { useEffect, useState } from "react";
import { FileText, Image as ImageIcon, Link2, Video, X } from "lucide-react";
import type { OrgResourceKind } from "@prisma/client";

export type OrgResourceOpt = {
  id: string;
  kind: OrgResourceKind;
  title: string;
};

function KindIcon({ kind }: { kind: OrgResourceKind }) {
  const cls = "h-3.5 w-3.5 shrink-0 text-themed-muted";
  switch (kind) {
    case "IMAGE":
      return <ImageIcon className={cls} />;
    case "PDF":
      return <FileText className={cls} />;
    case "VIDEO":
      return <Video className={cls} />;
    case "LINK":
      return <Link2 className={cls} />;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function OrgResourcePicker({
  resources,
  selectedIds,
  onChange,
  disabled,
}: {
  resources: OrgResourceOpt[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const byId = new Map(resources.map((r) => [r.id, r]));
  const selected = selectedIds
    .map((id) => byId.get(id))
    .filter((r): r is OrgResourceOpt => !!r);
  const available = resources.filter((r) => !selectedIds.includes(r.id));

  return (
    <div className="space-y-2">
      {selected.length > 0 && (
        <ul className="space-y-1">
          {selected.map((r) => (
            <li
              key={r.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-themed px-2.5 py-1.5 text-sm text-themed"
            >
              <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
                <KindIcon kind={r.kind} />
                <span className="truncate">{r.title}</span>
              </span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onChange(selectedIds.filter((id) => id !== r.id))}
                aria-label={`Remove "${r.title}"`}
                className="shrink-0 rounded p-1 text-red-400/60 hover:text-red-400 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <select
        value=""
        disabled={disabled || available.length === 0}
        onChange={(e) => {
          if (e.target.value) onChange([...selectedIds, e.target.value]);
        }}
        aria-label={
          available.length === 0
            ? "No more resources to attach"
            : selected.length > 0
              ? "Attach another resource"
              : "Attach a resource"
        }
        className="w-full rounded-lg border border-themed bg-transparent px-3 py-2 text-sm text-themed focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      >
        <option value="">
          {resources.length === 0
            ? "No resources in library yet"
            : available.length > 0
              ? "Attach a resource…"
              : "No more resources to attach"}
        </option>
        {available.map((r) => (
          <option key={r.id} value={r.id}>
            [{r.kind}] {r.title}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Load the flat org resource catalog for pickers. */
export function useOrgResourceCatalog() {
  const [resources, setResources] = useState<OrgResourceOpt[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/org/resources?all=1");
        if (!res.ok) return;
        const data = (await res.json()) as { resources?: OrgResourceOpt[] };
        if (!cancelled) setResources(data.resources ?? []);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { resources, loading };
}
