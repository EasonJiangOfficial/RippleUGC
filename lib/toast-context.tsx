"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorValueToMessage } from "@/lib/api/error-message";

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

/**
 * Last line of defence: guarantee `ToastItem.message` is a STRING.
 *
 * `ToastActions` types every message as `string`, and TypeScript therefore
 * checks nothing at the call sites that matter — the ones that forward a
 * value parsed off the wire:
 *
 *     const err = await safeJson<{ error?: string }>(res);
 *     toast.error(err?.error ?? "Couldn't schedule the post.");
 *
 * `safeJson<T>` is an unchecked cast, and ~40 routes in this repo answer a
 * validation failure with a ZOD FLATTEN — `{ error: { field: ["…"] } }`, an
 * OBJECT. When one of those reached `components/ui/Toast.tsx`, which renders
 * `{toast.message}` as a React child, React threw *"Objects are not valid as a
 * React child"* DURING RENDER. `ToastWrapper` is mounted by `AppLayout` inside
 * the ROOT layout — a sibling of the routed `children`, so OUTSIDE every
 * `error.tsx` segment boundary — so that throw escaped to `global-error.tsx`
 * and replaced the entire application with "Something went wrong". A rejected
 * form field white-screened the app (report: `.rac`, 2026-08-09, /posts/create
 * "it won't allow me to schedule/post it").
 *
 * Fixing only the call site would fix ONE of them. This is the choke point
 * every toast in the app passes through, so it is where the class of bug dies:
 * a non-string is rendered as the best sentence we can make of it (a Zod
 * flatten becomes its messages) and, failing that, a generic apology — never a
 * crash, and never the literal "[object Object]".
 *
 * Call sites should still use `apiErrorMessage()` — this produces a SAFE
 * message, that one produces a GOOD one.
 */
function coerceToastMessage(message: unknown): string {
  if (typeof message === "string") return message;
  return errorValueToMessage(message) ?? "Something went wrong.";
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);

  /**
   * Every in-flight auto-dismiss timer, so unmount can cancel all of them.
   *
   * A ref-tracked SET rather than an effect return, because the timers are not
   * created by an effect — `addToast` is an event-handler callback, so React's
   * normal `useEffect(() => () => clearTimeout(t))` contract cannot reach
   * them. Without this the 4s timer outlives the provider and fires
   * `setToasts` into a torn-down tree.
   *
   * That is not only a React warning. Under vitest it fires AFTER the
   * environment has been disposed, which surfaces as a `window is not defined`
   * UNHANDLED REJECTION — and a suite with zero failed tests and
   * `Errors 1 error` still EXITS 1 (the class PR #745 had to fix once before,
   * seen again on a loaded machine 2026-08-24). An agent reading only
   * "Tests 0 failed" calls that green while the gate disagrees.
   */
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
      timers.current.clear();
    },
    [],
  );

  const addToast = useCallback((type: ToastType, rawMessage: string) => {
    const id = `toast-${Date.now()}-${nextId++}`;
    const message = coerceToastMessage(rawMessage);
    const toast: ToastItem = { id, type, message, createdAt: Date.now() };
    setToasts((prev) => [...prev, toast]);

    // Auto-dismiss after 4 seconds
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
    timers.current.add(timer);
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
