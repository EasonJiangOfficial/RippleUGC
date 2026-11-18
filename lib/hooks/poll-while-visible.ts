/**
 * `setInterval` for client polls that a hidden tab should not pay for.
 *
 * While `document.visibilityState === "hidden"` a tick is skipped unless
 * `hiddenEveryMs` has passed since the last run (default: never). When the tab
 * becomes visible again `fn` runs at once, so the screen is fresh the moment
 * someone looks at it. Returns the cleanup.
 *
 * Why (2026-11-16, Vercel cost pass): every poll is a function invocation, a
 * middleware invocation and their observability events, and a forgotten tab
 * polled forever. `"hidden"` is tested explicitly: jsdom and prerendering
 * report other states, which must keep polling.
 */
export function pollWhileVisible(fn: () => void, intervalMs: number, hiddenEveryMs = Infinity): () => void {
  let last = Date.now();
  const run = () => {
    last = Date.now();
    fn();
  };
  const id = setInterval(() => {
    if (document.visibilityState === "hidden" && Date.now() - last < hiddenEveryMs) return;
    run();
  }, intervalMs);
  const onVisibility = () => {
    if (document.visibilityState === "visible") run();
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(id);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
