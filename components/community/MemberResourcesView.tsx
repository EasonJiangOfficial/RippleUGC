"use client";

/**
 * Student Resources tab — GET-only folder browser of the org library.
 *
 * No upload, rename, delete, or new-folder controls. Writes stay on the
 * leader /community/resources page. Signed download URLs come from the
 * member GET; a missing URL shows Unavailable, same as lesson attachments.
 */
import { useCallback, useEffect, useState } from "react";
import { ChevronRight, FolderOpen } from "lucide-react";
import {
  KindIcon,
  type OrgResourceKindLike,
} from "@/components/org/resource-kind-icon";

interface FolderRow {
  id: string;
  name: string;
  childFolderCount: number;
  resourceCount: number;
}

interface ResourceRow {
  id: string;
  kind: OrgResourceKindLike;
  title: string;
  url: string | null;
  downloadUrl: string | null;
}

interface Contents {
  folderId: string | null;
  breadcrumbs: { id: string; name: string }[];
  folders: FolderRow[];
  resources: ResourceRow[];
}

export function MemberResourcesView({ communityId }: { communityId: string }) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [contents, setContents] = useState<Contents | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (id: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ communityId });
        if (id) qs.set("folderId", id);
        const res = await fetch(
          `/api/community/member/resources?${qs.toString()}`,
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          throw new Error(body.error ?? "Could not load resources");
        }
        setContents((await res.json()) as Contents);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Could not load resources");
        setContents(null);
      } finally {
        setLoading(false);
      }
    },
    [communityId],
  );

  useEffect(() => {
    void load(folderId);
  }, [folderId, load]);

  return (
    <div data-testid="view-resources">
      <nav
        aria-label="Resource folders"
        className="mb-4 flex flex-wrap items-center gap-1 text-sm text-themed-muted"
      >
        <button
          type="button"
          onClick={() => setFolderId(null)}
          className="hover:text-themed"
        >
          All resources
        </button>
        {(contents?.breadcrumbs ?? []).map((crumb) => (
          <span key={crumb.id} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            <button
              type="button"
              onClick={() => setFolderId(crumb.id)}
              className="hover:text-themed"
            >
              {crumb.name}
            </button>
          </span>
        ))}
      </nav>

      {error && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_5%,transparent)] px-3 py-2 text-sm text-[var(--color-danger)]">
          <p>{error}</p>
          <button
            type="button"
            onClick={() => void load(folderId)}
            className="shrink-0 rounded-md border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] px-2.5 py-1 text-xs font-medium hover:bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)]"
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <p className="py-16 text-center text-sm text-themed-muted">Loading…</p>
      ) : !contents ? null : contents.folders.length === 0 &&
        contents.resources.length === 0 ? (
        <p className="py-10 text-center text-sm text-themed-muted">
          {contents.folderId === null
            ? "This library is empty."
            : "This folder is empty."}
        </p>
      ) : (
        <ul className="divide-y divide-themed rounded-md border border-themed">
          {contents.folders.map((folder) => (
            <li key={folder.id}>
              <button
                type="button"
                onClick={() => setFolderId(folder.id)}
                className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm text-themed hover:bg-[var(--surface-hover)]"
              >
                <FolderOpen className="h-4 w-4 shrink-0 text-themed-muted" />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {folder.name}
                </span>
                <span className="shrink-0 text-xs text-themed-dim">
                  {folder.childFolderCount + folder.resourceCount}
                </span>
              </button>
            </li>
          ))}
          {contents.resources.map((resource) => {
            const href =
              resource.kind === "LINK" ? resource.url : resource.downloadUrl;
            return (
              <li key={resource.id}>
                {href ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-w-0 items-center gap-2 px-4 py-3 text-sm text-[var(--color-primary)] hover:bg-[var(--surface-hover)] hover:underline"
                  >
                    <KindIcon kind={resource.kind} />
                    <span className="min-w-0 flex-1 truncate">
                      {resource.title}
                    </span>
                    <span className="shrink-0 text-[10px] uppercase tracking-wide text-themed-dim">
                      {resource.kind}
                    </span>
                  </a>
                ) : (
                  <span className="flex min-w-0 items-center gap-2 px-4 py-3 text-sm text-themed-muted">
                    <KindIcon kind={resource.kind} />
                    <span className="min-w-0 flex-1 truncate">
                      {resource.title}
                    </span>
                    <span className="shrink-0 text-[10px] font-medium uppercase tracking-wide text-[var(--color-warning)]">
                      Unavailable
                    </span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
