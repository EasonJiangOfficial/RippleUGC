"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

export type ToastType = "success" | "error" | "warning" | "info";

export interface ToastItem {
  readonly id: string;
  readonly type: ToastType;
  readonly message: string;
  readonly createdAt: number;
}

/**
 * The toast actions. Every member has a stable identity for the life of the
 * provider, so the actions object itself never changes identity — consumers
 * that list it in a `useCallback`/`useEffect` dependency array keep a stable
 * reference and stop re-running on every toast add / auto-dismiss.
 */
export interface ToastActions {
  readonly success: (message: string) => void;
  readonly error: (message: string) => void;
  readonly warning: (message: string) => void;
  readonly info: (message: string) => void;
  readonly dismiss: (id: string) => void;
}

// Two contexts, deliberately split:
//  - actions never change identity (a stable dependency for every consumer);
//  - the list changes on every add and every 4s auto-dismiss (renderer only).
// Merging them (the old single object literal) rebuilt the value on every
// toast, invalidating every consumer's memoized callbacks and re-firing their
// mount effects — which silently refetched and overwrote local form state.
const ToastActionsContext = createContext<ToastActions | null>(null);
const ToastListContext = createContext<readonly ToastItem[] | null>(null);

let nextId = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);

  const addToast = useCallback((type: ToastType, message: string) => {
    const id = `toast-${Date.now()}-${nextId++}`;
    const toast: ToastItem = { id, type, message, createdAt: Date.now() };
    setToasts((prev) => [...prev, toast]);

    // Auto-dismiss after 4 seconds
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const success = useCallback((msg: string) => addToast("success", msg), [addToast]);
  const error = useCallback((msg: string) => addToast("error", msg), [addToast]);
  const warning = useCallback((msg: string) => addToast("warning", msg), [addToast]);
  const info = useCallback((msg: string) => addToast("info", msg), [addToast]);

  // All five deps are stable (dismiss + the four wrappers over the stable
  // addToast), so this memo returns the same object identity for the life of
  // the provider — the whole point of the split.
  const actions = useMemo<ToastActions>(
    () => ({ success, error, warning, info, dismiss }),
    [success, error, warning, info, dismiss],
  );

  return (
    <ToastActionsContext.Provider value={actions}>
      <ToastListContext.Provider value={toasts}>
        {children}
      </ToastListContext.Provider>
    </ToastActionsContext.Provider>
  );
}

/**
 * Toast actions (`success`/`error`/`warning`/`info`/`dismiss`). The returned
 * object keeps a stable identity for the life of the provider, so it is safe
 * to list in dependency arrays.
 */
export function useToast(): ToastActions {
  const ctx = useContext(ToastActionsContext);
  if (!ctx) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}

/**
 * The live toast queue. Its identity changes on every add and every auto-
 * dismiss, so it is intended for the renderer only — do not list the result in
 * a dependency array of an effect you do not want re-running on every toast.
 */
export function useToastList(): readonly ToastItem[] {
  const ctx = useContext(ToastListContext);
  if (ctx === null) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return ctx;
}
