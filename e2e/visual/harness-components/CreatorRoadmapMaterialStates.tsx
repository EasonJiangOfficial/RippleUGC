"use client";

/**
 * Visual harness for ADMIN → Creator Roadmap → a step's MATERIAL block
 * (`app/admin/components/AdminCreatorRoadmapTab.tsx`).
 *
 * ═══ WHY IT STUBS THE NETWORK RATHER THAN TAKING PROPS ══════════════════════
 *
 * The tab takes NO props — it owns its transport (`GET /api/admin/settings`
 * for the override blob, `GET /api/community/courses` for the library) and
 * refuses to render an editor at all when either read is unknown. So there is
 * no fixture-only tier available: the only way to render it is over a stubbed
 * `window.fetch`, which is strictly better evidence anyway — the capture shows
 * the SHIPPED component in its SHIPPED wiring.
 *
 * The stub is installed in a `useState` initialiser, not an effect: the tab's
 * own `useEffect` fires both GETs immediately on mount, and an effect-based
 * stub loses that race.
 *
 * ═══ THE `uploading` CASE ═══════════════════════════════════════════════════
 *
 * Mid-upload is a state that only exists DURING a transfer, so it is produced
 * by really driving the file input and really starting the upload — over a fake
 * `XMLHttpRequest` that reports 45% of the bytes and then stalls. `xhrPut` in
 * lib/upload/multipart-upload.ts is what actually moves bytes and it is not
 * injectable from here, so the transport underneath it is what gets faked. The
 * pill, its percentage and its cancel button are all the real ones.
 */
import { useEffect, useState } from "react";
import AdminCreatorRoadmapTab from "@/app/admin/components/AdminCreatorRoadmapTab";

export type MaterialCase =
  /** A step with nothing attached — the state an admin starts from. */
  | "empty"
  /** A transfer in flight: real progress bar, real cancel. */
  | "uploading"
  /** A step carrying a video, a PDF, two links and notes. */
  | "full";

const LESSON_ID = "lesson-accounts";

/** The library as `/api/community/courses` returns it, per case. */
function libraryFor(kase: MaterialCase) {
  const lessons =
    kase === "full"
      ? [
          {
            id: LESSON_ID,
            title: "Connect your accounts",
            hasVideo: true,
            hasPdf: true,
            hasText: true,
            isEmpty: false,
            textContent:
              "Connect Instagram first. TikTok's approval can take a day, and you can keep planning while you wait.",
            resources: [
              { label: "Instagram: professional account setup", url: "https://help.instagram.com" },
              { label: "TikTok: business account", url: "https://support.tiktok.com" },
            ],
            orgResources: [],
          },
          {
            id: "lesson-how-ripple-works",
            title: "How Ripple works",
            hasVideo: true,
            hasPdf: false,
            hasText: false,
            isEmpty: false,
            textContent: null,
            resources: [],
            orgResources: [],
          },
        ]
      : [];
  return {
    courses: [
      {
        title: "Creator roadmap material",
        modules: [{ title: "Roadmap steps", lessons }],
      },
    ],
  };
}

function overridesFor(kase: MaterialCase) {
  return kase === "full" ? { steps: { accounts: { lessonId: LESSON_ID } } } : {};
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Answers every endpoint the tab touches, and nothing else. An unknown URL
 * rejects loudly rather than resolving empty, so a capture can never quietly
 * screenshot a page whose request went nowhere.
 */
function installStubs(kase: MaterialCase): void {
  if (typeof window === "undefined") return;

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.startsWith("/api/admin/settings")) {
      return json({ creatorRoadmapOverrides: overridesFor(kase) });
    }
    if (url.startsWith("/api/community/courses/lessons")) return json({});
    if (url.startsWith("/api/community/courses")) return json(libraryFor(kase));
    if (url.startsWith("/api/admin/creator-roadmap/material")) {
      return json({ lessonId: LESSON_ID }, 201);
    }
    // The presigned URL the fake XHR below will "PUT" to.
    throw new Error(`harness: unstubbed request to ${url}`);
  }) as typeof window.fetch;

  if (kase !== "uploading") return;

  // A transport that reports 45% and then goes quiet — the honest shape of a
  // big file on a slow line, which is the state worth photographing.
  class StalledXhr {
    status = 0;
    upload = {
      listeners: [] as Array<(e: ProgressEvent) => void>,
      addEventListener(_type: string, fn: (e: ProgressEvent) => void) {
        this.listeners.push(fn);
      },
    };
    addEventListener() {}
    removeEventListener() {}
    getResponseHeader() {
      return null;
    }
    open() {}
    setRequestHeader() {}
    abort() {}
    send(body: Blob) {
      const total = body?.size ?? 1_000_000;
      setTimeout(() => {
        for (const fn of this.upload.listeners) {
          fn({ lengthComputable: true, loaded: Math.round(total * 0.45), total } as ProgressEvent);
        }
      }, 60);
      // ...and never fires `load`. The upload stays in flight for the capture.
    }
  }
  (window as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = StalledXhr;
}

export function CreatorRoadmapMaterialStates({ kase }: { kase: MaterialCase }) {
  useState(() => installStubs(kase));

  // Open the "Connect your accounts" step, and for the uploading case pick a
  // file so a real transfer starts. Driving the real controls (rather than
  // forcing state) is what makes the screenshot evidence.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const click = (el: Element | null | undefined) =>
        (el as HTMLElement | undefined)?.click();
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

      for (let i = 0; i < 40 && !cancelled; i++) {
        const row = document.querySelector('[data-testid="creator-roadmap-row-accounts"]');
        const title = row?.querySelector("button:not([aria-label])");
        if (title) {
          click(title);
          break;
        }
        await wait(50);
      }
      if (kase !== "uploading") return;

      for (let i = 0; i < 40 && !cancelled; i++) {
        const slot = document.querySelector(
          '[data-testid="creator-roadmap-accounts-video-slot"] input[type="file"]',
        ) as HTMLInputElement | null;
        if (slot) {
          const dt = new DataTransfer();
          dt.items.add(
            new File([new Uint8Array(2_400_000)], "walkthrough.mp4", { type: "video/mp4" }),
          );
          slot.files = dt.files;
          slot.dispatchEvent(new Event("change", { bubbles: true }));
          break;
        }
        await wait(50);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [kase]);

  return <AdminCreatorRoadmapTab />;
}
