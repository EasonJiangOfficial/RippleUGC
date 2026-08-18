"use client";

/**
 * One fetch of GET /api/creator/editors.sendClips for Auto Poster surfaces.
 * Callers: app/posts/create/page.tsx provider; SendClipsToEditorButton;
 * CreatorEditorRoster. Owner: planner + New video + slideout share the gate.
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
};

const SendClipsAccessContext = createContext<SendClipsAccessState | null>(null);

const LOADING: SendClipsAccessState = {
  status: "loading",
  allowed: false,
  hasAssignedEditor: false,
  editorName: null,
  label: SEND_CLIPS_FALLBACK_LABEL,
};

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

export function SendClipsAccessProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  const [value, setValue] = useState<SendClipsAccessState>(LOADING);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/creator/editors?period=30d");
        const data: unknown = res.ok ? await res.json() : null;
        if (cancelled) return;
        setValue({ status: "ready", ...parseSendClips(data) });
      } catch {
        if (!cancelled) setValue({ status: "ready", ...parseSendClips(null) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <SendClipsAccessContext.Provider value={value}>
      {children}
    </SendClipsAccessContext.Provider>
  );
}

export function useSendClipsAccess(): SendClipsAccessState {
  return useContext(SendClipsAccessContext) ?? LOADING;
}
