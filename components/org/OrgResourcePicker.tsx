"use client";

/**
 * Multi-select picker for Org Resources library items — used by Course lesson
 * editor and Roadmap step builder. Full-replace semantics: `selectedIds` is the
 * complete attachment set (order preserved).
 */
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { X } from "lucide-react";
import type { OrgResourceKind } from "@prisma/client";
import { KindIcon } from "@/components/org/resource-kind-icon";
import {
  adminPlatformScopeHeader,
  pathnameIsAdminPlatformSurface,
} from "@/lib/community/admin-platform-scope";

export type OrgResourceOpt = {
  id: string;
  kind: OrgResourceKind;
  title: string;
};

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
  // /brand/course|roadmap, /community/course|roadmap, AND the admin's Editor
  // Course/Roadmap tabs all render this exact client component (see
  // app/brand/course/page.tsx's re-export), so the empty-library link has to
  // resolve per-surface at runtime rather than via a prop threaded through
  // every call site. The admin case points at the admin's OWN Editor
  // Resources TAB (still `/admin`, just `?tab=editor-resources`) rather than
  // navigating off `/admin` to `/community/resources` — that navigation used
  // to be the write hole here: the destination page is unreachable for an
  // admin with no org, and no signal carried onto it survives a second
  // in-page action. Staying on `/admin` needs no signal at all.
  const pathname = usePathname();
  const libraryHref = pathnameIsAdminPlatformSurface(pathname)
    ? "/admin?tab=editor-resources"
    : pathname?.startsWith("/brand")
      ? "/brand/resources"
      : "/community/resources";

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
                // `p-[15px]` brings the tap target to 44×44 (14px icon + 30px
                // padding) — up from ~22×22 (`p-1`). Unlike MemberRoadmapView's
                // `-m-3`/`p-3` pair (which cancels the footprint because that
                // row has its own comfortable card padding to spare), this
                // list is tightly packed (`space-y-1`), so the negative-margin
                // trick would make adjacent rows' hit areas overlap; letting
                // the row grow to fully contain the target avoids that.
                // Color is the themed `destructive` token at FULL strength —
                // not a fixed-opacity red-400 — so it clears the 3:1 WCAG
                // 1.4.11 floor for UI components in BOTH themes: red-400/60
                // measured ~2:1 against a white/near-white light card; the
                // themed token measures ~4.8:1 (light, #dc2626) / ~4.7:1
                // (dark, #ef4444). (An opacity MODIFIER on this custom color,
                // e.g. `text-destructive/80`, silently emits no CSS at all in
                // this Tailwind v3 config — verified against the compiled
                // stylesheet — so the hover state dims via the generic
                // `opacity` utility instead, which has no such gap.)
                className="shrink-0 rounded-full p-[15px] text-destructive hover:opacity-70 disabled:opacity-50"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {resources.length === 0 ? (
        // A disabled "No resources in library yet" dropdown was a dead end —
        // no route out of it. Link straight to the library for this surface
        // (fix scoped to whichever org owns the current route).
        <p className="rounded-lg border border-dashed border-themed px-3 py-2 text-sm text-themed-muted">
          No resources in library yet.{" "}
          <Link
            href={libraryHref}
            className="font-medium text-[var(--color-primary)] hover:underline"
          >
            Add some to the library
          </Link>
          .
        </p>
      ) : (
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
            {available.length > 0 ? "Attach a resource…" : "No more resources to attach"}
          </option>
          {available.map((r) => (
            <option key={r.id} value={r.id}>
              [{r.kind}] {r.title}
            </option>
          ))}
        </select>
      )}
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
        const res = await fetch("/api/org/resources?all=1", {
          headers: adminPlatformScopeHeader(),
        });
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
