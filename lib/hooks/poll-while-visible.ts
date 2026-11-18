/**
 * `setInterval` for client polls that a hidden tab should not pay for.
 *
 * While `document.visibilityState === "hidden"` ticks are skipped, and every
 * `round(hiddenEveryMs / intervalMs)`-th one runs (default: none). Counting
 * ticks, not comparing wall-clock time, keeps the hidden cadence at exactly
 * hiddenEveryMs: a tick that fired a millisecond early no longer waits a whole
 * extra interval. When the tab becomes visible again `fn` runs at once, unless
 * it ran in the last half interval, and the interval restarts from that
 * moment, so returning to the tab never fires two fetches back to back.
 * Returns the cleanup.
 *
 * Why (2026-11-16, Vercel cost pass): every poll is a function invocation, a
 * middleware invocation and their observability events, and a forgotten tab
 * polled forever. `"hidden"` is tested explicitly: jsdom and prerendering
 * report other states, which must keep polling.
 *
 * ponytail: browsers throttle timers in a long-hidden tab (Chrome: about one
 * wake-up a minute), which stretches the hidden cadence. It only polls less.
 */
export function pollWhileVisible(fn: () => void, intervalMs: number, hiddenEveryMs = Infinity): () => void {
  const hiddenTicks = Math.round(hiddenEveryMs / intervalMs);
  let skipped = 0;
  let last = Date.now();
  const run = () => {
    skipped = 0;
    last = Date.now();
    fn();
  };
  const tick = () => {
    if (document.visibilityState === "hidden" && ++skipped < hiddenTicks) return;
    run();
  };
  let id = setInterval(tick, intervalMs);
  const onVisibility = () => {
    if (document.visibilityState !== "visible") return;
    skipped = 0;
    if (Date.now() - last >= intervalMs / 2) run();
    clearInterval(id);
    id = setInterval(tick, intervalMs);
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(id);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
