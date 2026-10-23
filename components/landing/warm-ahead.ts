"use client";

/**
 * STREAM AND WARM AHEAD — the four small pieces that let a heavy section pay
 * for itself late, and quietly.
 *
 * Owner, 2026-09-04, asked whether the landing should sit behind a loading
 * screen: *"do you think it'd be better if there was a loading screen before
 * the person sees the site for everythign to load, how would you optimizie all
 * this for speed"* — then ruled it out, because *"I want it to be a smooth
 * scrolling experience though"*, and chose the other option: *"Okay stream and
 * warm ahead then."*
 *
 * So nothing is withheld behind a spinner. Instead:
 *   · `useNearViewport` starts a section's work N viewports BEFORE it is seen,
 *     so it is ready by the time it arrives rather than at the moment it does;
 *   · `whenIdle` puts anything speculative after the main thread has gone
 *     quiet, so it can never compete with hydration;
 *   · `warmAssets` trickles the big files into the HTTP cache one at a time at
 *     low priority, so the bytes are already local when the section asks;
 *   · `decodeInWorker` moves the CPU cost of unpacking those bytes off the
 *     main thread, so a 4.5 MB decode is not a 3-second freeze.
 *
 * Measured (dev server, 1440x900, cache disabled): before this, the Hall of
 * Fame's 4.45 MB `points.bin` was fetched from a mount effect at load whether
 * or not the visitor ever scrolled to it, and its 912,000-iteration decode ran
 * on the main thread as one task.
 *
 * No new dependencies. Everything here is SSR-safe: on the server every
 * function is inert and `useNearViewport` reports false.
 */

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";

/**
 * `useLayoutEffect` in a browser, `useEffect` on the server — the standard
 * isomorphic shim, because React warns (loudly, and correctly) about a layout
 * effect during SSR, where it can do nothing anyway.
 */
const useBeforePaintEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * True once `ref`'s element comes within `aheadViewports` screens below the
 * viewport (and one screen above, for a visitor arriving from a deep link and
 * scrolling up). It flips once and stays true — this gates work that must not
 * be undone when the section leaves again.
 *
 * Without an `IntersectionObserver` it reports true immediately: this hook
 * decides WHEN work happens, never WHETHER, so a browser that cannot observe
 * gets the old eager behaviour rather than a section that never loads.
 *
 * ⛔ AND IT ANSWERS AN ELEMENT THAT IS ALREADY THERE ON THE SPOT, WHICH IS NOT
 * A SHORTCUT — IT IS THE DIFFERENCE BETWEEN "warm ahead" AND "one second late".
 * An `IntersectionObserver`'s first callback is delivered at the browser's next
 * rendering step, and on a page still finishing hydration that step is a long
 * way off. Measured on a back navigation that restores scroll straight to the
 * underwater grid (dev server, 1440x900, three runs): gated on the observer
 * alone, the grid's first draw landed 0.8–1.5 s AFTER first contentful paint,
 * so the section was on screen and unpainted for that whole time; gated on
 * this synchronous read it is 0.07–0.14 s, which is the same frame.
 *
 * The `height > 0` guard is what keeps that honest: a environment with no
 * layout (jsdom, an element still `display: none`) measures every box as 0x0,
 * and a 0x0 box at the origin would otherwise read as "already here" and defeat
 * the gate everywhere. No measurable box → the observer decides, as before.
 */
export function useNearViewport(
  ref: RefObject<Element | null>,
  aheadViewports = 2,
): boolean {
  const [near, setNear] = useState(false);
  // ⚠️ BEFORE PAINT, NOT AFTER IT, AND THAT IS WORTH ANOTHER ~0.4s ON A DEEP
  // LINK. A `setNear(true)` from a passive effect is a whole extra scheduling
  // hop: React finishes the frame, paints, and only then re-renders and runs
  // the gated effect. From a layout effect the re-render is flushed before the
  // browser paints, so the section's own (still passive) work lands in the
  // FIRST passive flush — exactly where it used to be when it was ungated.
  // Measured on a restored-scroll landing at the underwater grid, six runs:
  // context created 0.44s AFTER first contentful paint from a passive effect,
  // 0.17s BEFORE it from here — the same as the ungated code.
  useBeforePaintEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const vh = window.innerHeight || 0;
    // The same band the observer's rootMargin describes, read once: one screen
    // above, `aheadViewports` below.
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.top < vh + vh * aheadViewports && r.bottom > -vh) {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin: `${vh}px 0px ${vh * aheadViewports}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, aheadViewports, near]);
  return near;
}

/**
 * Run `fn` at the first idle moment, or after `timeoutMs` at the latest.
 * Returns a canceller. `requestIdleCallback` where it exists, a plain timer
 * where it does not (Safari before 17).
 */
export function whenIdle(fn: () => void, timeoutMs = 2000): () => void {
  if (typeof window === "undefined") return () => {};
  const ric = window.requestIdleCallback;
  if (typeof ric === "function") {
    const id = ric(() => fn(), { timeout: timeoutMs });
    return () => window.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(fn, timeoutMs);
  return () => window.clearTimeout(id);
}

/** Does this browser honour `priority` in a fetch init? Probed once, lazily. */
let priorityProbe: boolean | null = null;
function supportsFetchPriority(): boolean {
  if (priorityProbe !== null) return priorityProbe;
  priorityProbe = false;
  try {
    // A Request reads every init member it knows about, so a getter that fires
    // is proof the member is implemented.
    new Request("https://example.invalid/", {
      get priority() {
        priorityProbe = true;
        return "low";
      },
    } as RequestInit);
  } catch {
    /* no Request, or the probe URL was rejected: assume not supported */
  }
  return priorityProbe;
}

/**
 * A visitor who is paying for these bytes, or waiting minutes for them, gets
 * nothing speculative at all.
 */
export function isStingyNetwork(): boolean {
  if (typeof navigator === "undefined") return false;
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (!c) return false;
  return c.saveData === true || c.effectiveType === "2g" || c.effectiveType === "slow-2g";
}

/**
 * Pull `urls` into the HTTP cache after hydration has gone quiet: one at a
 * time, in the order given, at low priority, so the section that needs them
 * finds them already local. Returns a canceller — call it when the real load
 * takes over, so a warm fetch and a real one never race for the same bytes.
 *
 * Never more than one in flight: the point is to be invisible, and six
 * parallel megabyte fetches are not invisible on a slow link.
 */
export function warmAssets(urls: readonly string[]): () => void {
  if (typeof window === "undefined" || urls.length === 0 || isStingyNetwork()) {
    return () => {};
  }
  const ac = typeof AbortController === "undefined" ? null : new AbortController();
  let stopped = false;
  const cancelIdle = whenIdle(() => {
    void (async () => {
      for (const url of urls) {
        if (stopped) return;
        try {
          const init: RequestInit = { signal: ac?.signal, credentials: "same-origin" };
          if (supportsFetchPriority()) (init as RequestInit & { priority: string }).priority = "low";
          const res = await fetch(url, init);
          // The body has to be drained or the cache never stores it.
          await res.arrayBuffer();
        } catch {
          /* a warm-up that fails costs nothing: the real load will retry */
        }
      }
    })();
  });
  return () => {
    if (stopped) return;
    stopped = true;
    cancelIdle();
    ac?.abort();
  };
}

/** What a decoder hands back: the value, plus whatever can be moved not copied. */
export type Decoded<T> = { result: T; transfer: Transferable[] };

/**
 * Fetch `url` and run `decode` on the bytes in a Blob-URL Web Worker, so a
 * long unpacking loop never lands on the main thread as one task. Resolves
 * with the decoder's result, moved back by transfer rather than copied.
 *
 * ⚠️ `decode` IS STRINGIFIED (`Function.prototype.toString`) INTO THE WORKER.
 * It must be self-contained — no imports, no module-scope constants, no
 * closure over anything — or it will throw a ReferenceError inside the worker
 * that only shows up at runtime. It is written that way so there is exactly
 * ONE decoder: the same function is the main-thread fallback.
 *
 * The fallback runs whenever the worker cannot: no `Worker`, no `Blob`, or a
 * Content-Security-Policy that refuses a `blob:` worker. That path is a single
 * main-thread task — which is precisely what this repo did before, so the
 * fallback is never worse than the status quo, only no better.
 */
export function decodeInWorker<T>(
  url: string,
  decode: (buf: ArrayBuffer) => Decoded<T>,
): Promise<T> {
  return runInWorker(url, decode).catch(async () => {
    const res = await fetch(url, { cache: "force-cache" });
    if (!res.ok) throw new Error(`fetch failed: HTTP ${res.status}`);
    return decode(await res.arrayBuffer()).result;
  });
}

function runInWorker<T>(url: string, decode: (buf: ArrayBuffer) => Decoded<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") {
      reject(new Error("no worker"));
      return;
    }
    // ⚠️ THE URL MUST BE ABSOLUTE BEFORE IT CROSSES INTO THE WORKER, AND THIS
    // LINE IS THE WHOLE FEATURE. A blob-URL worker's base is
    // `blob:http://host/<uuid>`, which has no path to resolve "/points.bin"
    // against, so a relative URL dies inside the worker with
    // `Failed to parse URL from /...`. That rejection is CAUGHT — the decode
    // quietly falls back to the main thread and the long task comes straight
    // back, with nothing on screen and nothing in the console to say so.
    // Measured 2026-09-04: that is exactly what the first cut did.
    const absolute = typeof location === "undefined" ? url : new URL(url, location.href).href;
    const src =
      `self.onmessage=async function(e){try{` +
      `var r=await fetch(e.data,{cache:"force-cache"});` +
      `if(!r.ok)throw new Error("fetch failed: HTTP "+r.status);` +
      `var d=(${decode.toString()})(await r.arrayBuffer());` +
      `self.postMessage({ok:true,result:d.result},d.transfer);` +
      `}catch(err){self.postMessage({ok:false,error:String((err&&err.message)||err)});}};`;
    let blobUrl = "";
    let worker: Worker | null = null;
    const done = (fn: () => void) => {
      fn();
      worker?.terminate();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
    try {
      blobUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      worker = new Worker(blobUrl);
    } catch (e) {
      done(() => reject(e instanceof Error ? e : new Error(String(e))));
      return;
    }
    worker.onmessage = (e: MessageEvent<{ ok: boolean; result?: T; error?: string }>) => {
      const d = e.data;
      done(() => (d?.ok ? resolve(d.result as T) : reject(new Error(d?.error ?? "decode failed"))));
    };
    // A CSP that refuses a blob: worker surfaces here, not at construction.
    worker.onerror = () => done(() => reject(new Error("worker failed")));
    worker.postMessage(absolute);
  });
}
