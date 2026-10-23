"use client";

/**
 * Org Resources library — shared by brand and community leaders.
 * Folder tree + IMAGE / PDF / VIDEO / LINK items. Backed by /api/org/resources*.
 *
 * `readOnly` is the CONFINED STAFF view (mounted at /editor/resources). Owner,
 * 2026-08-26: *"for editor resources they should be set by an admin, the editor
 * themselves shouldn't be able to set resources"* … *"only view them and
 * download stuff"*. It is presentation only — the authorization that makes it
 * true lives on the server, in app/api/org/resources/write-guard.ts, which
 * refuses every write verb for a STAFF seat whether or not a button exists.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FolderOpen,
  FolderPlus,
  FileText,
  Image as ImageIcon,
  Link2,
  Pencil,
  Plus,
  Trash2,
  Upload,
  Video,
  Download,
  ExternalLink,
  ChevronRight,
} from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { adminPlatformScopeHeader } from "@/lib/community/admin-platform-scope";
import {
  readApiFailure,
  type ApiFailureKind,
} from "@/lib/api/failure-reason";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";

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
  /** Signed GET, INLINE — the title link, so a click previews the file. */
  downloadUrl: string | null;
  /** Signed GET carrying `Content-Disposition: attachment` — the Download
   *  button. Optional so a cached/older payload still renders the button. */
  attachmentUrl?: string | null;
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

/**
 * ═══ `*_hidden` IS A CHOICE, NOT A FAILURE ═════════════════════════════════
 * When Settings → What people see → Team members hides Resources for a seat's
 * role, `lib/org/nav-feature-guard.ts` answers 404 `{ error: "resources_hidden" }`.
 * The reader used to get that literal string in a red error box beside a "Try
 * again" button that could never work, because there was nothing to retry.
 *
 * Everything below turns the code into copy a human can act on, and the load
 * path turns it into a whole-page state instead (see `hiddenByOrg`) — the same
 * shape as the `roadmap_disabled` state in app/community/roadmap/page.tsx.
 */
const HIDDEN_BY_ORG_MESSAGE =
  "Your organisation has turned Resources off for your role. Ask an owner or manager to switch it back on.";

/**
 * ═══ NO RAW `error` CODE EVER REACHES THE SCREEN ═══════════════════════════
 * The `*_hidden` case above was fixed one code at a time, and the NEXT code
 * walked straight through the same hole: an editor opening this page got a red
 * box reading **"Forbidden"** beside a "Try again" that could not work, because
 * `readError` fell through to `code || "Request failed"` — i.e. it printed
 * whatever string the route happened to put in `{ error }`, HTTP reason phrases
 * included. (The 403 itself was lib/community/auth.ts; this is the leak.)
 *
 * So the fallback is now per-CLASS, not per-code, using the shared classifier
 * in lib/api/failure-reason.ts. The server's own `error` string is shown ONLY
 * when it is a sentence a person can act on; a bare token ("Forbidden",
 * "resources_hidden") is replaced by the copy for its class.
 */
/**
 * ⚠️ THE ENGLISH FALLBACK, NOT THE RENDERED SENTENCE. The read path passes a
 * translator and `KIND_MESSAGE_KEYS` below is what actually renders; this map
 * is what an authoring call site (org leader, outside `EditorLocaleProvider`)
 * and any caller with no translator still get, byte for byte.
 */
const KIND_MESSAGE: Record<ApiFailureKind, string> = {
  unauthenticated: "Your session has expired. Sign in again to see Resources.",
  "not-entitled":
    "You do not have access to Resources. Ask an owner or manager of your organisation.",
  "not-found": "That folder is no longer here. Go back to All resources.",
  refused: "Resources could not be opened. Nothing was changed.",
  server: "Something went wrong on our end. Try again in a moment.",
  network: "Could not reach the server. Check your connection and try again.",
};

const KIND_MESSAGE_KEYS: Record<ApiFailureKind, MessageKey<"workspace">> = {
  unauthenticated: "resources.error.unauthenticated",
  "not-entitled": "resources.error.notEntitled",
  "not-found": "resources.error.notFound",
  refused: "resources.error.refused",
  server: "resources.error.server",
  network: "resources.error.network",
};

/**
 * Retrying the SAME request can only ever help when the refusal was not about
 * the request. A 401/403/404/4xx will answer identically forever, and offering
 * a button that cannot work is what made this page read as broken.
 */
const RETRYABLE_KINDS: ReadonlySet<ApiFailureKind> = new Set([
  "server",
  "network",
]);

/** A refused response, reduced to what this page has to decide. */
type ResourcesFailure = {
  /** The server's machine tag — for the `*_hidden` branch ONLY, never rendered. */
  code: string;
  /** One sentence, safe to show. */
  message: string;
  /** Whether a "Try again" button could possibly change the outcome. */
  retryable: boolean;
};

async function readFailure(
  res: Response,
  /**
   * Passed ONLY by the read path, which is the one a confined staff seat
   * reaches. The authoring calls below are org-leader only and mount outside
   * `EditorLocaleProvider`, so a translator there would resolve to exactly the
   * English in `KIND_MESSAGE` anyway.
   */
  t?: Translator<"workspace">,
): Promise<ResourcesFailure> {
  // `readApiFailure` already keeps machine tokens OUT of `reason` and puts them
  // in `code` (lib/api/failure-reason.ts), so `reason` is always safe to render
  // — this page only picks warmer, Resources-specific copy for the fallbacks.
  const failure = await readApiFailure(res);
  const code = failure.code ?? "";
  const hidden = isHiddenByOrgCode(code);
  return {
    code,
    message: hidden
      ? t
        ? t("resources.hidden.body")
        : HIDDEN_BY_ORG_MESSAGE
      : failure.fromServer
        ? // A sentence the SERVER wrote. It is already the only text specific
          // enough to act on, so it is rendered as it arrives rather than
          // guessed at from a code.
          failure.reason
        : t
          ? t(KIND_MESSAGE_KEYS[failure.kind])
          : KIND_MESSAGE[failure.kind],
    // A hidden feature is a choice, not a fault: never retryable either.
    retryable: !hidden && RETRYABLE_KINDS.has(failure.kind),
  };
}

/** Any `<navKey>_hidden` code — the visibility 404, whatever the key. */
function isHiddenByOrgCode(code: string): boolean {
  return code.endsWith("_hidden");
}

/** One human sentence for a failed mutation — for toasts and the error box. */
async function readError(res: Response): Promise<string> {
  return (await readFailure(res)).message;
}

/**
 * Every fetch this page makes to OUR OWN API — never to a presigned S3 PUT
 * URL (see `uploadFile` below), which must not carry it: it isn't part of
 * what the presigned URL's signature covers. One chokepoint so a future call
 * site can't silently miss the admin-platform-scope header the way the
 * create/upload legs here originally did.
 */
function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: { ...init?.headers, ...adminPlatformScopeHeader() },
  });
}

interface AttachedCounts {
  lessons: number;
  steps: number;
  total: number;
}

/** "3 lessons and 1 roadmap step" — the real blast radius, never a vague warning. */
function describeAttached(a: AttachedCounts): string {
  const parts: string[] = [];
  if (a.lessons > 0) {
    parts.push(`${a.lessons} ${a.lessons === 1 ? "lesson" : "lessons"}`);
  }
  if (a.steps > 0) {
    parts.push(`${a.steps} ${a.steps === 1 ? "roadmap step" : "roadmap steps"}`);
  }
  return parts.length > 0 ? parts.join(" and ") : "published content";
}

/**
 * Read a 409 from a DELETE and ask the leader to confirm the real consequence.
 * Returns true only if they explicitly accept.
 */
async function confirmDetach(res: Response, label: string): Promise<boolean> {
  const data = (await res.json().catch(() => ({}))) as {
    attached?: AttachedCounts;
  };
  const attached = data.attached ?? { lessons: 0, steps: 0, total: 0 };
  return window.confirm(
    `${label} is attached to ${describeAttached(attached)}. ` +
      `Deleting it removes it from those places for every member, and the ` +
      `file cannot be recovered. Delete anyway?`,
  );
}

export default function OrgResourcesPage({
  readOnly = false,
}: {
  readOnly?: boolean;
} = {}) {
  const [folderId, setFolderId] = useState<string | null>(null);
  const [contents, setContents] = useState<Contents | null>(null);
  /**
   * ⚠️ ALSO MOUNTED BY THE ORG-LEADER SURFACES (/brand, /community, /va), which
   * are OUTSIDE `EditorLocaleProvider`: `useEditorT` returns the English
   * translator there, so only /editor/resources changes language and the
   * authoring half stays byte-identical.
   */
  const t = useEditorT("workspace");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether "Try again" is offered beside `error`. False for every refusal the
  // server will repeat verbatim — see RETRYABLE_KINDS.
  const [retryable, setRetryable] = useState(true);
  // The org hid this feature for the viewer's role — a whole-page state, not
  // an error. See HIDDEN_BY_ORG_MESSAGE above.
  const [hiddenByOrg, setHiddenByOrg] = useState(false);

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
    // A thrown network failure below never reached the server, so it IS worth
    // retrying — reset to that before the request, and let a refusal say no.
    setRetryable(true);
    try {
      const qs = id ? `?folderId=${encodeURIComponent(id)}` : "";
      const res = await apiFetch(`/api/org/resources${qs}`);
      if (!res.ok) {
        const failure = await readFailure(res, t);
        // Not an error: the org switched this off for the viewer's role.
        // Render the explanation, and no "Try again" — there is nothing to
        // retry, and offering one is what made this read as a broken page.
        if (isHiddenByOrgCode(failure.code)) {
          setHiddenByOrg(true);
          setContents(null);
          return;
        }
        setRetryable(failure.retryable);
        throw new Error(failure.message);
      }
      const data = (await res.json()) as Contents;
      setHiddenByOrg(false);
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
      const res = await apiFetch("/api/org/resources/folders", {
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
      const res = await apiFetch(`/api/org/resources/folders/${id}`, {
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
      // Phase 1 — the server refuses with 409 + counts if anything in this
      // folder's subtree feeds a live lesson or roadmap step.
      let res = await apiFetch(`/api/org/resources/folders/${id}`, {
        method: "DELETE",
      });
      if (res.status === 409) {
        const ok = await confirmDetach(res, `Folder "${name}"`);
        if (!ok) return;
        res = await apiFetch(`/api/org/resources/folders/${id}?confirm=1`, {
          method: "DELETE",
        });
      }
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
      const res = await apiFetch("/api/org/resources", {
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

  /**
   * Presigned direct-to-S3 upload: presign → PUT the bytes straight to S3 →
   * record the row. The bytes never transit the Next route handler, which is
   * what used to cap every upload at Vercel's ~4.5MB request-body limit and
   * fail a 12MB PDF with an opaque, non-JSON platform 413.
   */
  async function uploadFile(file: File) {
    setBusy(true);
    setError(null);
    try {
      const contentType = file.type || "application/octet-stream";
      const title = file.name.trim().slice(0, 200) || "Untitled file";

      const signRes = await apiFetch("/api/org/resources/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: file.name,
          contentType,
          sizeBytes: file.size,
          folderId,
        }),
      });
      if (!signRes.ok) throw new Error(await readError(signRes));
      const { uploadUrl, storagePath } = (await signRes.json()) as {
        uploadUrl: string;
        storagePath: string;
      };

      // Deliberately the raw `fetch`, not `apiFetch` — this goes straight to
      // S3 against a presigned URL whose signature does not cover our custom
      // header; attaching it here would 403 the PUT.
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": contentType },
      });
      if (!putRes.ok) {
        throw new Error("Upload to storage failed. Please try again.");
      }

      // Only now does a row exist; an abandoned PUT leaves nothing behind.
      const res = await apiFetch("/api/org/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storagePath, title, folderId }),
      });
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
    if (!window.confirm(`Delete "${title}"? This cannot be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      let res = await apiFetch(`/api/org/resources/${id}`, { method: "DELETE" });
      if (res.status === 409) {
        const ok = await confirmDetach(res, `"${title}"`);
        if (!ok) return;
        res = await apiFetch(`/api/org/resources/${id}?confirm=1`, {
          method: "DELETE",
        });
      }
      if (!res.ok) throw new Error(await readError(res));
      await reload(folderId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete");
    } finally {
      setBusy(false);
    }
  }

  const crumbs = contents?.breadcrumbs ?? [];

  // Switched off for this viewer's role. No breadcrumbs, no toolbar, no retry
  // — every one of those is an affordance for a page that is not going to
  // load. Deliberately links nowhere: the reader here is a confined EDITOR or
  // VA seat, who cannot open the org's Settings screen that would undo it.
  if (hiddenByOrg) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-16 text-center">
        <FolderOpen className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
        <h1 className="text-body-sm">{t("resources.hidden.title")}</h1>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
          {t("resources.hidden.body")}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-heading-3">
            <FolderOpen className="h-6 w-6" />
            {t("resources.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {readOnly
              ? t("resources.description")
              : "Folders for images, PDFs, videos, and links."}
          </p>
        </div>
        {/* Authoring controls. A staff seat has none — see the docstring. */}
        {!readOnly && (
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
        )}
      </div>

      <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
        <button
          type="button"
          onClick={() => setFolderId(null)}
          className="hover:text-foreground"
        >
          {t("resources.allResources")}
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
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <p>{error}</p>
          {/* A failed load used to leave the page blank with a browser reload
              as the only recovery — but only offer this when repeating the
              request could actually change the answer. */}
          {retryable && (
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => void reload(folderId)}
              className="shrink-0 rounded-md border border-destructive/40 px-2.5 py-1 text-xs font-medium hover:bg-destructive/10 disabled:opacity-50"
            >
              {t("resources.retry")}
            </button>
          )}
        </div>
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
        <div className="text-caption flex items-center gap-2 py-16 text-themed-muted">
          <RippleLoader variant="inline" size={16} hideLabel color="current" />
          {t("resources.loading")}
        </div>
      ) : !contents ? null : (
        <div className="divide-y divide-border rounded-md border border-border">
          {contents.folders.length === 0 && contents.resources.length === 0 && (
            <div
              data-testid="org-resources-empty"
              className="px-4 py-10 text-center"
            >
              {/* At the root there IS no folder — the breadcrumb reads "All
                  resources" — so telling a brand-new leader "this folder is
                  empty" describes something that doesn't exist. */}
              {/* Keyed on the LOADED contents, not the local folderId state, so
                  the copy always describes the rows actually on screen. */}
              {/* A staff seat cannot add anything, so an empty state offering
                  "New folder" / "Upload a file" would describe a door that is
                  locked at the server. Say who fills this instead. */}
              {readOnly ? (
                <>
                  <p className="text-sm font-medium">
                    {t("resources.empty.title")}
                  </p>
                  <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                    {t("resources.empty.body")}
                  </p>
                </>
              ) : contents.folderId === null ? (
                <>
                  <p className="text-sm font-medium">Your library is empty</p>
                  <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
                    Add images, PDFs, videos, and links here, then attach them to
                    course lessons and roadmap steps.
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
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
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-50"
                    >
                      <Upload className="h-4 w-4" />
                      Upload a file
                    </button>
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  This folder is empty. Create a folder, add a link, or upload a
                  file.
                </p>
              )}
            </div>
          )}

          {contents.folders.map((f) => (
            <div
              key={f.id}
              className="flex items-center gap-3 px-4 py-3 hover:bg-muted/40"
            >
              {/* The rename <input> MUST NOT be a descendant of the navigation
                  <button>. Chromium natively activates an ancestor <button> on
                  Space, and React's stopPropagation cannot cancel that — so
                  every space key aborted the rename, silently discarded what
                  had been typed, and navigated into the folder. A leader could
                  not name a folder "Brand kit". It was also invalid HTML and a
                  nested-interactive a11y violation. */}
              <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
              {renamingId === f.id ? (
                <input
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void renameFolder(f.id);
                    if (e.key === "Escape") setRenamingId(null);
                  }}
                  aria-label={`Rename folder ${f.name}`}
                  className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-0.5 text-sm"
                  autoFocus
                />
              ) : (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  onClick={() => setFolderId(f.id)}
                >
                  <span className="truncate font-medium">{f.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {f.childFolderCount + f.resourceCount} items
                  </span>
                </button>
              )}
              {!readOnly && (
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
              )}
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
                  {/* `truncate` cannot ellipsize a FLEX container — the title
                      was cut mid-word with no "…" (1176px hidden at 1440px)
                      while the <p> below it ellipsized correctly. The truncating
                      element has to be the text node's own block. */}
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 font-medium hover:underline"
                    >
                      <span className="truncate">{r.title}</span>
                      <ExternalLink className="h-3 w-3 shrink-0 opacity-50" />
                    </a>
                  ) : (
                    // A null downloadUrl means signing failed
                    // (createSignedDownloadUrl(...).catch(() => null)). Without
                    // a label the row is indistinguishable from a healthy one
                    // minus the ↗ icon.
                    <div
                      className="flex items-center gap-1.5"
                      title="This file's download link could not be generated. Try again in a moment."
                    >
                      <span className="truncate font-medium text-muted-foreground">
                        {r.title}
                      </span>
                      <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                        Unavailable
                      </span>
                    </div>
                  )}
                  <p className="truncate text-xs text-muted-foreground">
                    {r.kind}
                    {r.sizeBytes != null ? ` · ${formatBytes(r.sizeBytes)}` : ""}
                    {r.kind === "LINK" && r.url ? ` · ${r.url}` : ""}
                  </p>
                </div>
                {readOnly ? (
                  // The one action a staff seat DOES have. The title link opens
                  // the item; this is the explicit "get the file" affordance,
                  // and it is absent for a LINK (nothing to download) or a
                  // resource whose signed URL failed.
                  r.kind !== "LINK" && r.downloadUrl ? (
                    <a
                      // `attachmentUrl` is signed with
                      // `Content-Disposition: attachment`, which is the ONLY
                      // thing that makes this save rather than open — the
                      // `download` attribute below is ignored on a
                      // cross-origin href, and every signed S3 URL is
                      // cross-origin. Falls back to the inline URL so a
                      // payload without the field still gives a working link.
                      href={r.attachmentUrl ?? r.downloadUrl}
                      download={r.filename ?? r.title}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={t("resources.downloadTitle", { title: r.title })}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs hover:bg-muted"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t("resources.download")}
                    </a>
                  ) : null
                ) : (
                  <button
                    type="button"
                    title="Delete"
                    disabled={busy}
                    onClick={() => void removeResource(r.id, r.title)}
                    className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
