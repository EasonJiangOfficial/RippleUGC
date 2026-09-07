"use client";

/**
 * Visual harness for the REAL `components/inspiration/TranscribeUrlPanel.tsx`
 * — imported, not copied, so it cannot drift from the shipped component
 * (README fidelity level 3).
 *
 * The panel drives itself entirely off two fetches
 * (`/api/inspiration/transcribe-url` then `/api/transcribe`), so the only
 * thing between it and a screenshot is a deterministic stub keyed on the
 * PASTED URL. The stub is installed during the render body — before any child
 * effect runs — for the same reason InlineVideoPlayerStates does it.
 *
 * Each case then drives the REAL input + REAL submit button, so what is
 * captured is the state a user's own click produces, not a hand-fed prop.
 */
import { useEffect, useRef, useState } from "react";
import { TranscribeUrlPanel } from "@/components/inspiration/TranscribeUrlPanel";
// Safe to import for real (unlike lib/transcription): this module is
// pure string constants with no imports of its own, so it bundles into a
// client component without dragging ioredis or prisma in behind it.
import {
  TRANSCRIBE_FAILURE_NO_AUDIO,
  TRANSCRIBE_FAILURE_NOT_FOUND,
  TRANSCRIBE_FAILURE_QUOTA,
} from "@/lib/inspiration/transcribe-failure-copy";

interface StubReply {
  status: number;
  body: unknown;
}

/** Per-case stubbed answers, keyed by the URL the case pastes. */
const CASES: ReadonlyArray<{
  readonly key: string;
  readonly label: string;
  /** The URL this case types, or null for the untouched empty state. */
  readonly url: string | null;
  readonly resolve?: StubReply;
  readonly transcribe?: StubReply;
  /**
   * Elapsed-time switch for the polling cases: `transcribe` is served until
   * this many ms after the FIRST /api/transcribe call for the case, then
   * `transcribeLate` takes over. This is what makes the poll window itself
   * observable in a browser — a job that finishes past the OLD 120s ceiling
   * cannot be staged with a single static reply.
   */
  readonly transcribeAfterMs?: number;
  readonly transcribeLate?: StubReply;
}> = [
  { key: "empty", label: "Empty — nothing pasted yet", url: null },
  {
    key: "polling",
    label: "In flight — worker job queued (202 poll)",
    url: "https://www.tiktok.com/@creatorx/video/7000000000000000001",
    resolve: {
      status: 200,
      body: { referenceVideoId: "tv-polling", referenceType: "TREND_VIDEO" },
    },
    transcribe: { status: 202, body: { status: "processing" } },
  },
  {
    key: "slow-delivery",
    label: "Slow job — delivered LONG after the old 120s ceiling",
    url: "https://www.tiktok.com/@creatorx/video/7000000000000000009",
    resolve: {
      status: 200,
      body: { referenceVideoId: "tv-slow", referenceType: "TREND_VIDEO" },
    },
    transcribe: { status: 202, body: { status: "processing" } },
    transcribeAfterMs: 150_000,
    transcribeLate: {
      status: 200,
      body: {
        transcript:
          "This one took two and a half minutes on the worker. Under the old " +
          "flat 5s / 24 attempt loop the client had already stopped watching, " +
          "so the only way to see these words was a full page reload.",
      },
    },
  },
  {
    key: "success",
    label: "Success — transcript returned",
    url: "https://www.instagram.com/reel/C0000000002/",
    resolve: {
      status: 200,
      body: {
        referenceVideoId: "pcv-success",
        referenceType: "PUBLIC_CREATOR_VIDEO",
      },
    },
    transcribe: {
      status: 200,
      body: {
        transcript:
          "Stop scrolling. I tested every single one of these for thirty days " +
          "so you don't have to. Number three is the one nobody talks about, " +
          "and it is the reason my last video did four million views. " +
          "Save this before it disappears.",
      },
    },
  },
  {
    key: "budget",
    label: "Daily ASR budget spent — try later, not a failure",
    url: "https://www.instagram.com/reel/C0000000003/",
    resolve: {
      status: 200,
      body: {
        referenceVideoId: "pcv-budget",
        referenceType: "PUBLIC_CREATOR_VIDEO",
      },
    },
    transcribe: {
      status: 429,
      body: {
        error:
          "Transcription is temporarily at capacity. Please try again later.",
        code: "asr_budget_exhausted",
        retryAt: "2026-09-01T00:00:00.000Z",
      },
    },
  },
  {
    key: "quota",
    label: "Download quota spent — try this link later, retry kept",
    url: "https://www.tiktok.com/@creatorx/video/7000000000000000004",
    resolve: {
      status: 200,
      body: { referenceVideoId: "tv-quota", referenceType: "TREND_VIDEO" },
    },
    // What the ROUTE now sends. lib/transcription.ts's
    // TIKTOK_DOWNLOAD_QUOTA_MESSAGE is the internal reason behind it;
    // app/api/transcribe maps it to this creator-facing line, which keeps the
    // original's meaning without the vendor plumbing. The raw constant still
    // reaches the Ask surface verbatim (lib/inspiration/ask-links.ts), which is
    // a different surface and is unchanged.
    transcribe: {
      status: 502,
      body: {
        error: TRANSCRIBE_FAILURE_QUOTA,
        reference: "cmq2rqntc0029xpqkfrzhsc5c",
      },
    },
  },
  {
    key: "no-audio",
    label: "Silent post — nothing to transcribe, and retrying will not help",
    url: "https://www.instagram.com/p/C0000000006/",
    resolve: {
      status: 200,
      body: {
        referenceVideoId: "pcv-no-audio",
        referenceType: "PUBLIC_CREATOR_VIDEO",
      },
    },
    transcribe: {
      status: 502,
      body: {
        error: TRANSCRIBE_FAILURE_NO_AUDIO,
        reference: "cmti7epkg01bks5qait9jyghh",
      },
    },
  },
  {
    key: "worker-died",
    label: "Worker job died — words, not the internal reason",
    url: "https://www.instagram.com/reel/C0000000007/",
    resolve: {
      status: 200,
      body: {
        referenceVideoId: "pcv-dead",
        referenceType: "PUBLIC_CREATOR_VIDEO",
      },
    },
    transcribe: {
      status: 502,
      body: {
        error: TRANSCRIBE_FAILURE_NOT_FOUND,
        reference: "cmti7epkg01bks5qait9jyghh",
      },
    },
  },
  {
    key: "bad-link",
    label: "Private / deleted post — the resolver's own copy (422)",
    url: "https://www.instagram.com/reel/C0000000005/",
    resolve: {
      status: 422,
      body: {
        error:
          "That Instagram post is private or has been deleted, so we can't read it.",
      },
    },
  },
];

function installStubFetch() {
  const byUrl = new Map(CASES.filter((c) => c.url).map((c) => [c.url!, c]));
  // The transcribe call carries only a row id, so remember which case each
  // resolved id belongs to.
  const byVideoId = new Map<string, (typeof CASES)[number]>();
  /** When each case was first polled — drives `transcribeAfterMs`. */
  const firstPollAt = new Map<string, number>();
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    let reply: StubReply = { status: 404, body: { error: "no stub" } };
    if (url === "/api/inspiration/transcribe-url") {
      const c = byUrl.get(String(body.url));
      if (c?.resolve) {
        reply = c.resolve;
        const id = (c.resolve.body as { referenceVideoId?: string })
          .referenceVideoId;
        if (id) byVideoId.set(id, c);
      }
    } else if (url === "/api/transcribe") {
      const c = byVideoId.get(String(body.videoId));
      if (c?.transcribe) {
        const first = firstPollAt.get(c.key) ?? Date.now();
        firstPollAt.set(c.key, first);
        reply =
          c.transcribeAfterMs !== undefined &&
          c.transcribeLate &&
          Date.now() - first >= c.transcribeAfterMs
            ? c.transcribeLate
            : c.transcribe;
      }
    }
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    } as unknown as Response;
  }) as typeof fetch;
}

export function TranscribeUrlPanelStates() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  const rootRef = useRef<HTMLDivElement | null>(null);

  // Drive the REAL controls once, after mount.
  //
  // Two passes, and the gap between them is load-bearing: typing and clicking
  // in the same tick clicks a button React has not re-rendered yet, so it is
  // still `disabled` and the handler still reads an empty `url`. Fill first,
  // let React commit, then click.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const sectionOf = (key: string) =>
      root.querySelector<HTMLElement>(`[data-case="${key}"]`);

    for (const c of CASES) {
      if (!c.url) continue;
      const input = sectionOf(c.key)?.querySelector<HTMLInputElement>(
        '[data-testid="transcribe-url-input"]',
      );
      if (!input) continue;
      // React tracks the last value it wrote; go through the native setter so
      // the synthetic input event is not swallowed as a no-op.
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, c.url);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }

    const timer = setTimeout(() => {
      for (const c of CASES) {
        if (!c.url) continue;
        sectionOf(c.key)
          ?.querySelector<HTMLButtonElement>(
            '[data-testid="transcribe-url-submit"]',
          )
          ?.click();
      }
    }, 50);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div ref={rootRef} className="space-y-8">
      {CASES.map((c) => (
        <div key={c.key} data-case={c.key} className="space-y-2">
          <div className="text-xs font-medium text-themed">{c.label}</div>
          <TranscribeUrlPanel />
        </div>
      ))}
    </div>
  );
}
