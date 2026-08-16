"use client";

/**
 * Read-only member library. Browse folders and open files or links.
 * Backed by GET /api/community/[communityId]/resources. No upload,
 * create, rename, or delete. Those stay on the leader OrgResourcesPage.
 */
import { useCallback, useEffect, useState } from "react";
import { ChevronRight, ExternalLink, FolderOpen } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { KindIcon, type OrgResourceKindLike } from "@/components/org/resource-kind-icon";

interface FolderRow {
  id: string;
  name: string;
  parentId: string | null;
  childFolderCount: number;
  resourceCount: number;
}

interface ResourceRow {
  id: string;
  kind: OrgResourceKindLike;
  title: string;
  url: string | null;
  sizeBytes: number | null;
  downloadUrl: string | null;
}

interface Contents {
  folderId: string | null;
  breadcrumbs: { id: string; name: string }[];
  folders: FolderRow[];
  resources: ResourceRow[];
}

function formatBytes(n: number | null): string {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function MemberResourcesView({ communityId }: { communityId: string }) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [contents, setContents] = useState<Contents | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    async (id: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const qs = id ? `?folderId=${encodeURIComponent(id)}` : "";
        const res = await fetch(
          `/api/community/${communityId}/resources${qs}`,
        );
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error ?? "Failed to load");
        }
        setContents((await res.json()) as Contents);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load");
        setContents(null);
      } finally {
        setLoading(false);
      }
    },
    [communityId],
  );

  useEffect(() => {
    void reload(folderId);
  }, [folderId, reload]);

  const crumbs = contents?.breadcrumbs ?? [];

  return (
    <div>
      <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm text-themed-muted">
        <button
          type="button"
          onClick={() => setFolderId(null)}
          className="hover:text-themed"
        >
          All resources
        </button>
        {crumbs.map((c) => (
          <span key={c.id} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5" />
            <button
              type="button"
              onClick={() => setFolderId(c.id)}
              className="hover:text-themed"
            >
              {c.name}
            </button>
          </span>
        ))}
      </nav>

      {error && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed">
          <p>{error}</p>
          <button
            type="button"
            disabled={loading}
            onClick={() => void reload(folderId)}
            className="shrink-0 border border-[var(--hairline)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--surface-hover)] disabled:opacity-50"
          >
            Try again
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-16 text-sm text-themed-muted">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label="Loading resources"
            size={14}
          />
          Loading
        </div>
      ) : !contents ? null : (
        <div className="divide-y divide-[var(--hairline)] border border-[var(--hairline)]">
          {contents.folders.length === 0 && contents.resources.length === 0 && (
            <div
              data-testid="member-resources-empty"
              className="px-4 py-10 text-center"
            >
              <p className="text-sm font-medium text-themed">
                {contents.folderId === null
                  ? "No resources have been shared yet"
                  : "This folder is empty"}
              </p>
            </div>
          )}

          {contents.folders.map((f) => (
            <button
              key={f.id}
              type="button"
              className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[var(--surface-hover)]"
              onClick={() => setFolderId(f.id)}
            >
              <FolderOpen className="h-4 w-4 shrink-0 text-themed-muted" />
              <span className="min-w-0 flex-1 truncate font-medium text-themed">
                {f.name}
              </span>
              <span className="shrink-0 text-xs text-themed-muted">
                {f.childFolderCount + f.resourceCount} items
              </span>
            </button>
          ))}

          {contents.resources.map((r) => {
            const href = r.kind === "LINK" ? r.url : r.downloadUrl;
            return (
              <div
                key={r.id}
                className="flex items-center gap-3 px-4 py-3 hover:bg-[var(--surface-hover)]"
              >
                <KindIcon kind={r.kind} className="h-4 w-4 shrink-0 text-themed-muted" />
                <div className="min-w-0 flex-1">
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 font-medium text-themed hover:underline"
                    >
                      <span className="truncate">{r.title}</span>
                      <ExternalLink className="h-3 w-3 shrink-0 text-themed-dim" />
                    </a>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium text-themed-muted">
                        {r.title}
                      </span>
                      <span className="shrink-0 border border-[var(--hairline)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-themed-muted">
                        Unavailable
                      </span>
                    </div>
                  )}
                  <p className="truncate text-xs text-themed-muted">
                    {r.kind}
                    {r.sizeBytes != null ? ` · ${formatBytes(r.sizeBytes)}` : ""}
                    {r.kind === "LINK" && r.url ? ` · ${r.url}` : ""}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
