"use client";

/**
 * Org Resources library — shared by brand and community leaders.
 * Folder tree + IMAGE / PDF / VIDEO / LINK items. Backed by /api/org/resources*.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FolderOpen,
  FolderPlus,
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  Upload,
  Video,
  ExternalLink,
  ChevronRight,
} from "lucide-react";

type ResourceKind = "IMAGE" | "PDF" | "VIDEO" | "LINK";

interface FolderRow {
  id: string;
  name: string;
  parentId: string | null;
  sortOrder: number;
  createdAt: string;
  childFolderCount: number;
  resourceCount: number;
}

interface ResourceRow {
  id: string;
  kind: ResourceKind;
  title: string;
  url: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  filename: string | null;
  folderId: string | null;
  sortOrder: number;
  createdAt: string;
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

function KindIcon({ kind }: { kind: ResourceKind }) {
  const cls = "h-4 w-4 shrink-0 text-muted-foreground";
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

async function readError(res: Response): Promise<string> {
  const data = await res.json().catch(() => ({}));
  return (data as { error?: string })?.error ?? "Request failed";
}

export default function OrgResourcesPage() {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [contents, setContents] = useState<Contents | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newFolderName, setNewFolderName] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkTitle, setLinkTitle] = useState("");
  const [linkUrl, setLinkUrl] = useState("");

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const fileInputRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(async (id: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const qs = id ? `?folderId=${encodeURIComponent(id)}` : "";
      const res = await fetch(`/api/org/resources${qs}`);
      if (!res.ok) throw new Error(await readError(res));
      const data = (await res.json()) as Contents;
      setContents(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
      setContents(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload(folderId);
  }, [folderId, reload]);

  async function createFolder() {
    const name = newFolderName.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/org/resources/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, parentId: folderId }),
      });
      if (!res.ok) throw new Error(await readError(res));
      setNewFolderName("");
      setShowNewFolder(false);
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to create folder");
    } finally {
      setBusy(false);
    }
  }

  async function renameFolder(id: string) {
    const name = renameValue.trim();
    if (!name) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/org/resources/folders/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error(await readError(res));
      setRenamingId(null);
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to rename");
    } finally {
      setBusy(false);
    }
  }

  async function removeFolder(id: string, name: string) {
    if (
      !window.confirm(
        `Delete folder "${name}" and everything inside it? This cannot be undone.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/org/resources/folders/${id}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(await readError(res));
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete folder");
    } finally {
      setBusy(false);
    }
  }

  async function createLink() {
    const title = linkTitle.trim();
    const url = linkUrl.trim();
    if (!title || !url) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/org/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, url, folderId }),
      });
      if (!res.ok) throw new Error(await readError(res));
      setLinkTitle("");
      setLinkUrl("");
      setShowLinkForm(false);
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add link");
    } finally {
      setBusy(false);
    }
  }

  async function uploadFile(file: File) {
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("title", file.name);
      if (folderId) form.set("folderId", folderId);
      const res = await fetch("/api/org/resources", { method: "POST", body: form });
      if (!res.ok) throw new Error(await readError(res));
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function removeResource(id: string, title: string) {
    if (!window.confirm(`Delete "${title}"?`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/org/resources/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await readError(res));
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete");
    } finally {
      setBusy(false);
    }
  }

  const crumbs = contents?.breadcrumbs ?? [];

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <FolderOpen className="h-6 w-6" />
            Resources
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Folders for images, PDFs, videos, and links.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowNewFolder(true);
              setShowLinkForm(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            <FolderPlus className="h-4 w-4" />
            New folder
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setShowLinkForm(true);
              setShowNewFolder(false);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Add link
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" />
            Upload
          </button>
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept="image/jpeg,image/png,image/gif,image/webp,application/pdf,video/mp4,video/quicktime,video/webm"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void uploadFile(f);
            }}
          />
        </div>
      </div>

      <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        <button
          type="button"
          onClick={() => setFolderId(null)}
          className="hover:text-foreground"
        >
          All resources
        </button>
        {crumbs.map((c) => (
          <span key={c.id} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5" />
            <button
              type="button"
              onClick={() => setFolderId(c.id)}
              className="hover:text-foreground"
            >
              {c.name}
            </button>
          </span>
        ))}
      </nav>

      {error && (
        <p className="mb-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {showNewFolder && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-md border border-border p-3">
          <input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void createFolder();
            }}
            placeholder="Folder name"
            className="min-w-[12rem] flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm"
            autoFocus
          />
          <button
            type="button"
            disabled={busy || !newFolderName.trim()}
            onClick={() => void createFolder()}
            className="rounded-md bg-foreground px-3 py-1.5 text-sm text-background disabled:opacity-50"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => {
              setShowNewFolder(false);
              setNewFolderName("");
            }}
            className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      )}

      {showLinkForm && (
        <div className="mb-4 space-y-2 rounded-md border border-border p-3">
          <input
            value={linkTitle}
            onChange={(e) => setLinkTitle(e.target.value)}
            placeholder="Title"
            className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
            autoFocus
          />
          <input
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://…"
            className="w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm"
            onKeyDown={(e) => {
              if (e.key === "Enter") void createLink();
            }}
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy || !linkTitle.trim() || !linkUrl.trim()}
              onClick={() => void createLink()}
              className="rounded-md bg-foreground px-3 py-1.5 text-sm text-background disabled:opacity-50"
            >
              Add link
            </button>
            <button
              type="button"
              onClick={() => {
                setShowLinkForm(false);
                setLinkTitle("");
                setLinkUrl("");
              }}
              className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading…
        </div>
      ) : !contents ? null : (
        <div className="divide-y divide-border rounded-md border border-border">
          {contents.folders.length === 0 && contents.resources.length === 0 && (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">
              This folder is empty. Create a folder, add a link, or upload a file.
            </p>
          )}

          {contents.folders.map((f) => (
            <div
              key={f.id}
              className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40"
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                onClick={() => setFolderId(f.id)}
              >
                <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
                {renamingId === f.id ? (
                  <input
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") void renameFolder(f.id);
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-0.5 text-sm"
                    autoFocus
                  />
                ) : (
                  <span className="truncate font-medium">{f.name}</span>
                )}
                <span className="shrink-0 text-xs text-muted-foreground">
                  {f.childFolderCount + f.resourceCount} items
                </span>
              </button>
              <div className="flex shrink-0 gap-1">
                {renamingId === f.id ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void renameFolder(f.id)}
                    className="rounded px-2 py-1 text-xs hover:bg-muted"
                  >
                    Save
                  </button>
                ) : (
                  <button
                    type="button"
                    title="Rename"
                    onClick={() => {
                      setRenamingId(f.id);
                      setRenameValue(f.name);
                    }}
                    className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  title="Delete folder"
                  disabled={busy}
                  onClick={() => void removeFolder(f.id, f.name)}
                  className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}

          {contents.resources.map((r) => {
            const href =
              r.kind === "LINK" ? r.url : r.downloadUrl;
            return (
              <div
                key={r.id}
                className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40"
              >
                <KindIcon kind={r.kind} />
                <div className="min-w-0 flex-1">
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 truncate font-medium hover:underline"
                    >
                      {r.title}
                      <ExternalLink className="h-3 w-3 shrink-0 opacity-50" />
                    </a>
                  ) : (
                    <span className="truncate font-medium">{r.title}</span>
                  )}
                  <p className="truncate text-xs text-muted-foreground">
                    {r.kind}
                    {r.sizeBytes != null ? ` · ${formatBytes(r.sizeBytes)}` : ""}
                    {r.kind === "LINK" && r.url ? ` · ${r.url}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  title="Delete"
                  disabled={busy}
                  onClick={() => void removeResource(r.id, r.title)}
                  className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
