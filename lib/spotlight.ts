"use client";

/**
 * spotlight — a small reusable "navigate here and draw attention to this
 * control" mechanism.
 *
 * WHY THIS EXISTS: several checklist/CTA links (the Getting Started roadmap
 * card today) navigate a creator to another page and want the landing page
 * to make obvious WHICH button they should click next — e.g. "Continue:
 * Connect posting source →" should land on the Auto Poster with the actual
 * Connect posting source button visibly flashing, not just a generic page
 * load. Rather than one-off wiring per CTA, this module is the single shared
 * primitive:
 *
 *   1. The SOURCE link is built with `withSpotlight(href, targetId)`, which
 *      appends `?spotlight=<targetId>` to the destination URL.
 *   2. The DESTINATION page calls `useSpotlightTarget<T>(targetId)` and
 *      attaches the returned `ref` to the element that should be spotlit. On
 *      mount, if the URL's `spotlight` param matches `targetId`, the hook
 *      scrolls that element into view and applies a brief attention flash
 *      (2-3 pulses of the app's accent color, ~2s, then it settles back to
 *      normal), then strips the `spotlight` param from the URL so a refresh
 *      or back/forward navigation doesn't replay it.
 *
 * Respects `prefers-reduced-motion: reduce`: no pulsing animation, just a
 * static accent ring shown for the same window (`.spotlight-ring-static`
 * in app/globals.css — see also the belt-and-suspenders CSS override there
 * that force-disables `.spotlight-flash`'s animation under reduced motion).
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** The query param carrying the id of the element to spotlight on arrival. */
export const SPOTLIGHT_PARAM = "spotlight";

/** How long the flash (animated or static) stays applied before it's cleared. */
export const SPOTLIGHT_FLASH_DURATION_MS = 2000;

/**
 * Appends `?spotlight=<targetId>` to `href` — `&spotlight=…` if `href`
 * already has a query string, preserving any `#hash` at the end.
 */
export function withSpotlight(href: string, targetId: string): string {
  const hashIndex = href.indexOf("#");
  const path = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${SPOTLIGHT_PARAM}=${encodeURIComponent(targetId)}${hash}`;
}

export interface SpotlightTarget<T extends HTMLElement> {
  /** Attach to the element that should be spotlit when this page is the
   *  `?spotlight=<targetId>` destination. */
  readonly ref: RefObject<T | null>;
  /** True while the flash (animated or static) is applied. */
  readonly active: boolean;
}

/**
 * Wires a destination element to be scrolled into view and briefly
 * highlighted when the page was reached via a `withSpotlight(href, targetId)`
 * link. See module docs above for the full contract.
 */
export function useSpotlightTarget<T extends HTMLElement = HTMLElement>(
  targetId: string,
): SpotlightTarget<T> {
  const ref = useRef<T | null>(null);
  const [active, setActive] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const spotlightParam = searchParams.get(SPOTLIGHT_PARAM);

  useEffect(() => {
    if (spotlightParam !== targetId) return;
    const el = ref.current;
    if (!el) return;

    const reducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    const flashClass = reducedMotion ? "spotlight-ring-static" : "spotlight-flash";

    el.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
    el.classList.add(flashClass);
    setActive(true);

    const timer = setTimeout(() => {
      el.classList.remove(flashClass);
      setActive(false);
    }, SPOTLIGHT_FLASH_DURATION_MS);

    // Strip the param so a refresh or back/forward nav doesn't replay the
    // flash — this also naturally prevents the effect from re-firing once
    // the param is gone (spotlightParam !== targetId on the next run).
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete(SPOTLIGHT_PARAM);
    const query = nextParams.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spotlightParam, targetId]);

  return { ref, active };
}
