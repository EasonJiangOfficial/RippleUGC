"use client";

/**
 * The bottom-edge fade of a list that scrolls inside a capped box (the coach
 * creator page's Progress log and Reminders, `max-h-[24rem]`): while more sits
 * below the fold the edge fades, so a cut-off row reads as "scroll for more"
 * and not as clipped content. Gone once scrolled to the end.
 *
 * "More below" is re-measured on scroll AND whenever the box or its content
 * changes size (a ResizeObserver on the box and each direct child, re-armed
 * when the children change): rows loading in, a "Done (n)" disclosure
 * opening, the equal-height notes row stretching the box, a window resize.
 * Measured on scroll alone, the fade went stale on every one of those.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";

export const SCROLL_FADE_BOTTOM: CSSProperties = {
  maskImage: "linear-gradient(to bottom, #000 calc(100% - 3rem), transparent)",
  WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 3rem), transparent)",
};

export function useScrollFade<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null);
  const [moreBelow, setMoreBelow] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    setMoreBelow(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  }, []);

  useEffect(() => {
    const el = ref.current;
    update();
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    const observeAll = () => {
      ro.disconnect();
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    };
    observeAll();
    const mo =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            observeAll();
            update();
          });
    mo?.observe(el, { childList: true });
    return () => {
      ro.disconnect();
      mo?.disconnect();
    };
  }, [update]);

  return {
    ref,
    moreBelow,
    onScroll: update,
    style: moreBelow ? SCROLL_FADE_BOTTOM : undefined,
  };
}
