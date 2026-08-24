"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * `setTimeout` that cannot outlive the component that armed it.
 *
 * WHY THIS EXISTS. A timer armed inside an EVENT HANDLER is not reachable by
 * React's normal `useEffect(() => () => clearTimeout(t))` contract — there is
 * no effect to clean up. So the classic `setTimeout(() => setCopied(false),
 * 2000)` in a click handler stays armed after the component unmounts and then
 * calls `setState` into a torn-down tree.
 *
 * On its own that is usually cosmetic (a React warning). Under vitest it is
 * not: the callback can fire AFTER the environment is disposed, which surfaces
 * as a `window is not defined` UNHANDLED REJECTION — and a suite with zero
 * failed tests plus `Errors 1 error` still EXITS 1. That is the #745 class
 * this repo has already been bitten by twice.
 *
 * `lib/toast-context.tsx` carries the same ref-tracked Set inline (it is a
 * provider with extra prose about the failure mode); this hook is that pattern
 * for the ~16 ordinary components that repeat it.
 *
 * Returns a STABLE `arm(fn, ms)` — safe in a `useCallback` dependency array.
 * Behaviour is otherwise identical to `setTimeout`: the callback still fires
 * on time while mounted. Unmount is the only thing that cancels it.
 */
export function useUnmountSafeTimeout() {
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(
    () => () => {
      for (const t of timers.current) clearTimeout(t);
      timers.current.clear();
    },
    [],
  );

  return useCallback((fn: () => void, ms: number) => {
    const id = setTimeout(() => {
      timers.current.delete(id);
      fn();
    }, ms);
    timers.current.add(id);
    return id;
  }, []);
}
