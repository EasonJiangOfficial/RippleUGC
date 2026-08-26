/**
 * Jump to an element by id, honouring `prefers-reduced-motion`.
 *
 * The v3 page is a scroll-scrubbed cinematic: several acts are `position:
 * sticky` canvases inside very tall spacers. A native `#hash` jump still
 * works there (the target keeps a real document position), but Safari and
 * Chrome disagree about smoothness inside a sticky stage, so we drive it
 * ourselves and fall through to the browser if the id is not mounted yet.
 */
export function scrollToId(id: string, event?: { preventDefault(): void }) {
  const el = typeof document === "undefined" ? null : document.getElementById(id);
  if (!el) return; // no preventDefault → the plain `href="#id"` still fires
  event?.preventDefault();
  const reduced =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Offset by the fixed nav (h-14 = 56px) so the target's own heading is not
  // parked underneath the chrome.
  const top = el.getBoundingClientRect().top + window.scrollY - 64;
  window.scrollTo({ top, behavior: reduced ? "auto" : "smooth" });
}
