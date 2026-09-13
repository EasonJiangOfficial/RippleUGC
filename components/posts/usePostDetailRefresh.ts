"use client";
import { useCallback, useEffect, useRef } from "react";

/** Display-only refresh. Never hydrates editable form fields or issues mutations. */
export function usePostDetailRefresh<T>({ open, postId, enabled, onData }: { open: boolean; postId?: string; enabled: boolean; onData: (post: T) => void }) {
  const current = useRef({ open, postId });
  current.current = { open, postId };
  const apply = useRef(onData);
  apply.current = onData;
  const sequence = useRef(0);
  const controllers = useRef(new Set<AbortController>());
  const invalidateReads = useCallback(() => {
    sequence.current += 1;
    controllers.current.forEach(controller => controller.abort());
    controllers.current.clear();
  }, []);
  const readPost = useCallback(async (id: string): Promise<T | null> => {
    if (!current.current.open || id !== current.current.postId) return null;
    const revision = ++sequence.current;
    const controller = new AbortController();
    controllers.current.add(controller);
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(`/api/posts/${id}`, { signal: controller.signal });
      const post = response.ok ? await response.json() as T : null;
      return !controller.signal.aborted && revision === sequence.current && current.current.open && current.current.postId === id ? post : null;
    } catch { return null; }
    finally { clearTimeout(timeout); controllers.current.delete(controller); }
  }, []);
  useEffect(() => invalidateReads, [open, postId, invalidateReads]);
  useEffect(() => {
    if (!open || !postId || !enabled) return;
    let disposed = false;
    let inFlight = false;
    const refresh = async () => {
      if (disposed || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      const post = await readPost(postId);
      if (!disposed && post) apply.current(post);
      inFlight = false;
    };
    let stream: EventSource | null = null;
    const connect = () => {
      if (stream || document.visibilityState === "hidden" || typeof EventSource === "undefined") return;
      stream = new EventSource(`/api/posts/${postId}/events`);
      stream.onmessage = event => { try { JSON.parse(event.data); void refresh(); } catch { /* Invalid signal. */ } };
      stream.onerror = () => { stream?.close(); stream = null; void refresh(); };
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") { stream?.close(); stream = null; invalidateReads(); }
      else { connect(); void refresh(); }
    };
    const timer = setInterval(() => void refresh(), 15000);
    connect();
    document.addEventListener("visibilitychange", visibility);
    return () => { disposed = true; clearInterval(timer); stream?.close(); document.removeEventListener("visibilitychange", visibility); invalidateReads(); };
  }, [open, postId, enabled, readPost, invalidateReads]);
  return { readPost, invalidateReads };
}
