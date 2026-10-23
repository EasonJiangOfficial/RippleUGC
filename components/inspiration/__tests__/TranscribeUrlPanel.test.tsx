// @vitest-environment jsdom
/**
 * TranscribeUrlPanel — the standalone paste-a-link transcription tool on the
 * inspiration page.
 *
 * What these tests actually pin (they are not "does it render"):
 *  - a non-Pro user never gets the tool at all (page-level gate);
 *  - Instagram AND TikTok links both resolve and transcribe (Instagram is
 *    fully supported — do not build around a phantom limitation);
 *  - an unparseable URL is refused BEFORE any /api/transcribe call, so no
 *    scrape, no row, no ASR;
 *  - the same link twice makes ONE /api/transcribe call (cache hit);
 *  - a 429 `asr_budget_exhausted` reads as "come back later" and WITHDRAWS
 *    the retry control — it is not a transcription failure;
 *  - the TikTok download-quota refusal is rendered verbatim, not as
 *    "transcription failed".
 */
import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { TranscribeUrlPanel } from "@/components/inspiration/TranscribeUrlPanel";
import { InspirationCreatorsPage } from "@/components/inspiration/InspirationCreatorsPage";
import { __transcriptCacheForTests } from "@/components/posts/useReferenceTranscript";
import { TIKTOK_DOWNLOAD_QUOTA_MESSAGE } from "@/lib/transcription";

const IG_URL = "https://www.instagram.com/reel/Cabc123/";
const TIKTOK_URL = "https://www.tiktok.com/@creatorx/video/7123456789";

type Handler = (body: unknown) => { status?: number; json: unknown };

const handlers = new Map<string, Handler>();
const calls: string[] = [];

function jsonRes(status: number, json: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => json,
  } as unknown as Response;
}

beforeEach(() => {
  handlers.clear();
  calls.length = 0;
  __transcriptCacheForTests.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(url);
      const handler = handlers.get(url);
      if (!handler) return jsonRes(404, { error: `no handler for ${url}` });
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const { status = 200, json } = handler(body);
      return jsonRes(status, json);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function transcribeCallCount(): number {
  return calls.filter((u) => u === "/api/transcribe").length;
}

function submit(url: string) {
  fireEvent.change(screen.getByTestId("transcribe-url-input"), {
    target: { value: url },
  });
  fireEvent.click(screen.getByTestId("transcribe-url-submit"));
}

function resolvesTo(referenceVideoId: string, referenceType: string) {
  handlers.set("/api/inspiration/transcribe-url", () => ({
    json: { referenceVideoId, referenceType },
  }));
}

describe("TranscribeUrlPanel", () => {
  it("transcribes an Instagram link end to end", async () => {
    resolvesTo("pcv-ig", "PUBLIC_CREATOR_VIDEO");
    handlers.set("/api/transcribe", (body) => {
      expect(body).toEqual({
        videoId: "pcv-ig",
        referenceType: "PUBLIC_CREATOR_VIDEO",
      });
      return { json: { transcript: "Wait for it. This is the hook." } };
    });

    render(<TranscribeUrlPanel />);
    submit(IG_URL);

    expect(
      await screen.findByTestId("video-transcript-text"),
    ).toHaveTextContent("Wait for it.");
    expect(transcribeCallCount()).toBe(1);
  });

  it("still transcribes under React's double-invoked effects (StrictMode)", async () => {
    // The hook cancels any in-flight poll in its unmount cleanup, which
    // StrictMode runs between the two mounts. A kick-off effect that refused
    // to fire a second time therefore left the panel stuck on an empty
    // "Script" block — caught in the visual harness, pinned here.
    resolvesTo("pcv-strict", "PUBLIC_CREATOR_VIDEO");
    handlers.set("/api/transcribe", () => ({
      json: { transcript: "Survived the double mount." },
    }));

    render(
      <StrictMode>
        <TranscribeUrlPanel />
      </StrictMode>,
    );
    submit(IG_URL);

    expect(
      await screen.findByTestId("video-transcript-text"),
    ).toHaveTextContent("Survived the double mount.");
  });

  it("transcribes a TikTok link end to end", async () => {
    resolvesTo("tv-tt", "TREND_VIDEO");
    handlers.set("/api/transcribe", (body) => {
      expect(body).toEqual({ videoId: "tv-tt", referenceType: "TREND_VIDEO" });
      return { json: { transcript: "Three things nobody tells you." } };
    });

    render(<TranscribeUrlPanel />);
    submit(TIKTOK_URL);

    expect(
      await screen.findByTestId("video-transcript-text"),
    ).toHaveTextContent("Three things nobody tells you.");
  });

  it("polls while the worker job is in flight (202), then shows the transcript", async () => {
    resolvesTo("pcv-poll", "PUBLIC_CREATOR_VIDEO");
    let attempt = 0;
    handlers.set("/api/transcribe", () => {
      attempt += 1;
      return attempt === 1
        ? { status: 202, json: { status: "processing" } }
        : { json: { transcript: "Done at last." } };
    });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<TranscribeUrlPanel />);
      submit(IG_URL);
      expect(await screen.findByTestId("transcribe-url-status")).toHaveTextContent(
        /transcribing/i,
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(
        await screen.findByTestId("video-transcript-text"),
      ).toHaveTextContent("Done at last.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an unparseable URL without ever calling /api/transcribe", async () => {
    handlers.set("/api/inspiration/transcribe-url", () => ({
      status: 400,
      json: {
        error:
          "Unrecognized video URL. Paste a TikTok, Instagram, or YouTube link.",
      },
    }));

    render(<TranscribeUrlPanel />);
    submit("https://example.com/nope");

    expect(await screen.findByTestId("transcribe-url-error")).toHaveTextContent(
      "Unrecognized video URL",
    );
    expect(transcribeCallCount()).toBe(0);
    expect(screen.queryByTestId("video-transcript-section")).toBeNull();
  });

  it("surfaces a 422 scrape failure with the resolver's own copy", async () => {
    handlers.set("/api/inspiration/transcribe-url", () => ({
      status: 422,
      json: { error: "That Instagram post is private, so we can't read it." },
    }));

    render(<TranscribeUrlPanel />);
    submit(IG_URL);

    expect(await screen.findByTestId("transcribe-url-error")).toHaveTextContent(
      "That Instagram post is private",
    );
    expect(transcribeCallCount()).toBe(0);
  });

  it("hits the cache on a second request for the same link — no second ASR call", async () => {
    resolvesTo("pcv-cache", "PUBLIC_CREATOR_VIDEO");
    handlers.set("/api/transcribe", () => ({
      json: { transcript: "Cached script." },
    }));

    render(<TranscribeUrlPanel />);
    submit(IG_URL);
    await screen.findByTestId("video-transcript-text");
    expect(transcribeCallCount()).toBe(1);

    submit(IG_URL);
    await waitFor(() => expect(calls.length).toBeGreaterThan(2));
    // The resolver ran again (a cheap library hit); transcription did NOT.
    expect(transcribeCallCount()).toBe(1);
    expect(screen.getByTestId("video-transcript-text")).toHaveTextContent(
      "Cached script.",
    );
  });

  it("renders an exhausted ASR budget as try-later and withdraws the retry control", async () => {
    resolvesTo("pcv-budget", "PUBLIC_CREATOR_VIDEO");
    handlers.set("/api/transcribe", () => ({
      status: 429,
      json: {
        error:
          "Transcription is temporarily at capacity. Please try again later.",
        code: "asr_budget_exhausted",
        retryAt: "2026-08-31T00:00:00.000Z",
      },
    }));

    render(<TranscribeUrlPanel />);
    submit(IG_URL);

    const err = await screen.findByTestId("transcribe-url-transcript-error");
    expect(err).toHaveTextContent(/temporarily at capacity/i);
    expect(err).not.toHaveTextContent(/failed/i);
    // A re-click before the daily counter resets is a guaranteed no-op, so the
    // affordance is withdrawn rather than offered.
    expect(screen.queryByTestId("transcribe-url-retry")).toBeNull();
  });

  it("renders the TikTok download-quota refusal verbatim, with retry still offered", async () => {
    resolvesTo("tv-quota", "TREND_VIDEO");
    handlers.set("/api/transcribe", () => ({
      status: 502,
      json: { error: TIKTOK_DOWNLOAD_QUOTA_MESSAGE },
    }));

    render(<TranscribeUrlPanel />);
    submit(TIKTOK_URL);

    expect(
      await screen.findByTestId("transcribe-url-transcript-error"),
    ).toHaveTextContent(TIKTOK_DOWNLOAD_QUOTA_MESSAGE);
    // Not a budget denial — a real retry can work once quota frees up.
    expect(screen.getByTestId("transcribe-url-retry")).toBeTruthy();
  });
});

describe("InspirationCreatorsPage gating of the transcription tool", () => {
  it("does not render the tool for a FREE user", async () => {
    handlers.set("/api/user/plan", () => ({
      json: { isPro: false, isMax: false, trial: { isTrialing: false } },
    }));
    render(<InspirationCreatorsPage />);
    await screen.findByText("Unlock the research desk");
    expect(screen.queryByTestId("transcribe-url-panel")).toBeNull();
  });

  it("renders the tool for a Pro user (not Max) alongside the locked console", async () => {
    // ⛳ `softwareFeaturesAvailable` ADDED AT THE v2 <- main MERGE (2026-08-31).
    // This case arrived from `main`, where the page's library gate read `isPro`.
    // On this branch InspirationCreatorsPage reads `softwareFeaturesAvailable`
    // instead — owner ruling 2026-08-15, "give LITE everything except boosted",
    // so the gate is the SERVER's `isSoftwareFeatureEligible` rather than a raw
    // tier check. `isPro` alone therefore never reached ProContent and the panel
    // never rendered. The case's intent is unchanged: a paying non-Max creator
    // still gets the standalone transcription tool.
    //
    // ⛳ AND `inspirationAvailable` REPLACED IT ON 2026-09-03. The page's
    // library gate moved again — owner: *"limit the inspiration page to pro and
    // max plan no lite"* — so it now reads the server's `isInspirationEligible`
    // rather than `isSoftwareFeatureEligible`, which still admits LITE. Both
    // fields are set here so the fixture states the real payload a PRO account
    // receives, and so the case keeps testing PRO (the tier this ruling
    // ADMITS) rather than accidentally testing the field name.
    handlers.set("/api/user/plan", () => ({
      json: {
        isPro: true,
        isMax: false,
        softwareFeaturesAvailable: true,
        inspirationAvailable: true,
        trial: { isTrialing: false },
      },
    }));
    handlers.set("/api/inspiration/niches", () => ({ json: { niches: [] } }));
    render(<InspirationCreatorsPage />);
    expect(await screen.findByTestId("transcribe-url-panel")).toBeTruthy();
  });
});
