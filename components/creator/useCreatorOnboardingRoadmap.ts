"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { sessionIsEditor } from "@/lib/editor/session";
import type { CreatorOnboardingRoadmap } from "@/lib/creator/onboarding-roadmap-shared";
import { useOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

/**
 * @param initial A roadmap the CALLER already resolved (app/roadmap/page.tsx).
 * When present the mount fetch is skipped. Absent ⇒ fetch on mount.
 */
export function useCreatorOnboardingRoadmap(initial?: CreatorOnboardingRoadmap) {
  const { data: session, update } = useSession();
  const editor = sessionIsEditor(session?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined);
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const skipFetch = useRef(initial !== undefined);
  const [roadmap, setRoadmap] = useState<CreatorOnboardingRoadmap | null>(
    initial ?? null,
  );
  const [loading, setLoading] = useState(initial === undefined);
  const [denied, setDenied] = useState(false);

  const reload = useCallback(async () => {
    if (editorRef.current) { setRoadmap(null); setLoading(false); return; }
    try {
      const res = await fetch("/api/creator/onboarding-roadmap");
      if (res.ok) {
        setDenied(false);
        const next = await res.json();
        if (!editorRef.current) setRoadmap(next);
      }
      else {
        setRoadmap(null);
        if (res.status === 403) {
          setDenied(true);
          void update?.().catch(() => {});
        }
      }
    } catch {
      setRoadmap(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (editor) { setRoadmap(null); setLoading(false); return; }
    if (skipFetch.current) return;
    void reload();
  }, [editor, reload]);

  // Same reason as the editor hook: the dismiss control is in another subtree
  // and navigates client-side, so the Sidebar kept a stale roadmap (and its
  // Onboarding row) until a hard reload. Re-FETCH — the server stays the one
  // source of truth. See lib/onboarding/display-sync.ts.
  useOnboardingDisplayChanged(reload);

  return { roadmap: editor ? null : roadmap, loading: editor ? false : loading, denied: editor || denied, reload };
}
