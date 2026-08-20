"use client";

/**
 * One fetch of GET /api/creator/editors.sendClips for Auto Poster surfaces.
 * Callers: app/posts/create/page.tsx provider; SendClipsToEditorButton;
 * CreatorEditorRoster. Owner: planner + New video + slideout share the gate.
 *
 * THE SERVER IS THE AUTHORITY. `sendClips` comes straight from
 * lib/editor/editing-access.ts `resolveSendClipsAccess` — Pro/Max OR an
 * org-assigned editor, so a Lite creator WITH an assigned editor is allowed.
 * No surface may recompute that rule from a plan string.
 *
 * The provider is an OPTIMISATION, not a requirement: it shares one fetch
 * across the many planner rows on /posts/create. `useSendClipsAccess` fetches
 * for itself when no provider is mounted, so a surface added outside one (the
 * post detail page) still gets the real answer instead of sitting on the
 * loading state forever and silently rendering nothing.
 */
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  SEND_CLIPS_FALLBACK_LABEL,
  sendClipsToEditorLabel,
} from "@/lib/editor/send-clips-copy";
import type { SendClipsAccess } from "@/lib/editor/editing-access";

export type SendClipsAccessState = SendClipsAccess & {
  status: "loading" | "ready";
  /**
   * The creator's OWN auto-editing switch (User.autoEditingEnabled).
   *
   * A sibling of `sendClips`, not a field inside it: `SendClipsAccess` is the
   * server's authorization answer and is owned by lib/editor/editing-access.ts.
   * This is a preference. They compose in `canSeeAutoEditingUi`.
   *
   * Defaults TRUE everywhere it cannot be read — a payload that predates the
   * column, or a failed fetch, must not silently hide a working feature.
   */
  autoEditingEnabled: boolean;
};

const SendClipsAccessContext = createContext<SendClipsAccessState | null>(null);

const LOADING: SendClipsAccessState = {
  status: "loading",
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: SEND_CLIPS_FALLBACK_LABEL,
  autoEditingEnabled: true,
};

/** `autoEditing.enabled`, defaulting TRUE for anything unreadable. */
function parseAutoEditing(data: unknown): boolean {
  if (!data || typeof data !== "object") return true;
  const raw = (data as { autoEditing?: unknown }).autoEditing;
  if (!raw || typeof raw !== "object") return true;
  return (raw as { enabled?: unknown }).enabled !== false;
}

function parseSendClips(data: unknown): SendClipsAccess {
  const raw =
    data && typeof data === "object" && "sendClips" in data
      ? (data as { sendClips?: unknown }).sendClips
      : null;
  if (!raw || typeof raw !== "object") {
    return {
      allowed: false,
      hasAssignedEditor: false,
      editorName: null,
      label: SEND_CLIPS_FALLBACK_LABEL,
    };
  }
  const row = raw as {
    allowed?: unknown;
    hasAssignedEditor?: unknown;
    editorName?: unknown;
    label?: unknown;
  };
  const editorName =
    typeof row.editorName === "string" && row.editorName.trim()
      ? row.editorName.trim()
      : null;
  return {
    allowed: row.allowed === true,
    hasAssignedEditor: row.hasAssignedEditor === true,
    editorName,
    label:
      typeof row.label === "string" && row.label.trim()
        ? row.label
        : sendClipsToEditorLabel(editorName),
  };
}

/**
 * The one fetch. `enabled` is false when a provider above us already did it,
 * so the hook order stays identical either way (no conditional hooks).
 */
function useFetchedSendClipsAccess(enabled: boolean): SendClipsAccessState {
  const [value, setValue] = useState<SendClipsAccessState>(LOADING);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/creator/editors?period=30d");
        const data: unknown = res.ok ? await res.json() : null;
        if (cancelled) return;
        setValue({
          status: "ready",
          ...parseSendClips(data),
          autoEditingEnabled: parseAutoEditing(data),
        });
      } catch {
        if (!cancelled) {
          setValue({
            status: "ready",
            ...parseSendClips(null),
            autoEditingEnabled: true,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return value;
}

export function SendClipsAccessProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const value = useFetchedSendClipsAccess(true);

  return (
    <SendClipsAccessContext.Provider value={value}>
      {children}
    </SendClipsAccessContext.Provider>
  );
}

export function useSendClipsAccess(): SendClipsAccessState {
  const shared = useContext(SendClipsAccessContext);
  const own = useFetchedSendClipsAccess(shared === null);
  return shared ?? own;
}
