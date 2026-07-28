// @vitest-environment jsdom
/**
 * ReferenceVideoViewer — async (worker-based) transcript polling.
 *
 * The /api/transcribe route now answers one of three ways (shared contract):
 *   200 { transcript }            → ready (cached or produced inline).
 *   202 { status: "processing" }  → a worker job was enqueued; poll again.
 *   4xx/5xx { error }             → hard failure; stop.
 *
 * This file covers the 202 → 200 happy path: the button must enter the
 * "Transcribing…" state, show the "up to a minute" helper line, re-POST the
 * same endpoint every 5s, and render the transcript once a 200 lands. We
 * drive the 5s poll with vitest fake timers.
 *
 * NB: a fresh fetch mock + a unique videoId per test keeps each case isolated
 * from the module-level transcriptCache (which persists across renders).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ReferenceVideoViewer } from '@/components/posts/ReferenceVideoViewer';
import { ToastProvider } from '@/lib/toast-context';
import type { ReferenceVideoSnapshot } from '@/lib/planner/reference-video';
import type { ReactNode } from 'react';

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

const snapshot: ReferenceVideoSnapshot = {
  title: 'Creator skincare routine',
  thumbnailUrl: 'https://example.com/thumb.jpg',
  videoUrl: 'https://example.com/clip.mp4',
  postUrl: 'https://example.com/p/abc',
  platform: 'TIKTOK',
  createdAt: '2026-05-01T00:00:00.000Z',
};

function renderViewer(
  videoId: string,
  referenceType: 'PUBLIC_CREATOR_VIDEO' | 'TREND_VIDEO' = 'PUBLIC_CREATOR_VIDEO',
) {
  return render(
    withToast(
      <ReferenceVideoViewer
        open
        onClose={() => {}}
        postId="post_test"
        snapshot={snapshot}
        // Transcription is on-demand for BOTH reference types — the route
        // dispatches on referenceType to the matching table.
        referenceType={referenceType}
        referenceVideoId={videoId}
        onUnlink={async () => true}
      />,
    ),
  );
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('<ReferenceVideoViewer /> — stacking above PlannerSlideout', () => {
  it('renders the modal at MODAL_LAYER_ELEVATED (z-[120]) so it sits above the posting slideout', () => {
    render(
      withToast(
        <ReferenceVideoViewer
          open
          onClose={() => {}}
          postId="post_stack"
          snapshot={snapshot}
          referenceType="PUBLIC_CREATOR_VIDEO"
          referenceVideoId="stacking-z"
          onUnlink={async () => true}
        />,
      ),
    );

    const dialog = screen.getByRole('dialog');
    const root = dialog.closest('.fixed.inset-0');
    expect(root?.className).toMatch(/z-\[120\]/);
  });
});

describe('<ReferenceVideoViewer /> — async transcript polling', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('polls after a 202 {processing} and renders the transcript on the next 200', async () => {
    // First POST → enqueued (202); second POST (after the 5s poll) → ready.
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing' }))
      .mockResolvedValueOnce(jsonResponse(200, { transcript: 'hello' }))
      // 3rd call: the auto-fill PATCH that writes the transcript into Script.
      .mockResolvedValue(jsonResponse(200, {}));

    renderViewer('creator-async-1');

    const btn = screen.getByRole('button', { name: /transcribe.*script/i });

    // Click → first POST fires and resolves to 202. Flush the microtasks so
    // the component processes the response and schedules the poll.
    await act(async () => {
      fireEvent.click(btn);
    });

    // Spinner state + the "up to a minute" helper line are visible, and the
    // endpoint was hit exactly once so far. (The disabled button's accessible
    // name flips to "Transcribing…" while the worker job is in flight.)
    expect(
      screen.getByRole('button', { name: /transcribing…/i }),
    ).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      /this can take up to a minute/i,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('/api/transcribe');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body as string)).toEqual({
      videoId: 'creator-async-1',
      referenceType: 'PUBLIC_CREATOR_VIDEO',
    });

    // No transcript yet.
    expect(screen.queryByText('hello')).not.toBeInTheDocument();

    // Advance past the 5s poll interval → second POST fires and returns 200.
    // advanceTimersByTimeAsync flushes the chained microtasks too, so the
    // transcript is committed by the time it resolves.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    // Two transcribe POSTs + the auto-fill PATCH that writes the generated
    // transcript straight into the post's Script field (no manual copy-paste).
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(screen.getByText('hello')).toBeInTheDocument();
    const patchCall = fetchSpy.mock.calls.find(
      (c) => c[0] === '/api/posts/post_test',
    );
    expect(patchCall?.[1]?.method).toBe('PATCH');
    expect(JSON.parse(patchCall?.[1]?.body as string)).toEqual({
      script: 'hello',
    });

    // Loop terminated: spinner gone, helper line cleared, button back to the
    // "Show transcript" affordance.
    expect(
      screen.queryByRole('button', { name: /transcribing…/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /show transcript/i }),
    ).toBeInTheDocument();
  });

  it('renders a multi-sentence transcript one sentence per line (display-only reflow)', async () => {
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(200, { transcript: 'Hello world. This is a test.' }),
      )
      // Auto-fill PATCH that writes the transcript into Script.
      .mockResolvedValue(jsonResponse(200, {}));

    renderViewer('creator-lines-1');

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /transcribe.*script/i }),
      );
    });

    // The rendered node's textContent must be the actual line-broken text —
    // removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here.
    const el = screen.getByTestId('transcript-text');
    expect(el.textContent).toBe('Hello world.\nThis is a test.');
  });

  it('stops polling and surfaces the error on a 4xx during polling', async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing' }))
      .mockResolvedValueOnce(jsonResponse(415, { error: 'Unsupported media type.' }));

    renderViewer('creator-async-2');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /transcribe.*script/i }));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/unsupported media type/i)).toBeInTheDocument();
    // Spinner off and no further polls happen even after more time passes.
    expect(
      screen.queryByRole('button', { name: /transcribing…/i }),
    ).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('a 429 asr_budget_exhausted denial shows the honest capacity message and disables the button (no guaranteed-no-op retry)', async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(429, {
        error: 'Transcription is temporarily at capacity. Please try again later.',
        code: 'asr_budget_exhausted',
        retryAt: '2026-07-26T00:00:00.000Z',
      }),
    );

    renderViewer('creator-budget-1');

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /transcribe.*script/i }),
      );
    });

    // The route's own honest message, never a generic failure string.
    expect(
      screen.getByText(
        /transcription is temporarily at capacity\. please try again later\./i,
      ),
    ).toBeInTheDocument();

    // The button must be disabled — a re-click before the daily counter
    // resets is a guaranteed no-op, exactly the reasoning that removed
    // Retry from InlineVideoPlayer's permanently-unsupported states.
    const btn = screen.getByRole('button', { name: /transcribe.*script/i });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('a genuine 4xx failure (not budget-exhausted) leaves the button enabled for a real retry', async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(415, { error: 'Unsupported media type.' }))
      .mockResolvedValueOnce(jsonResponse(200, { transcript: 'second try' }))
      .mockResolvedValue(jsonResponse(200, {}));

    renderViewer('creator-genuine-fail-1');

    const btn = screen.getByRole('button', { name: /transcribe.*script/i });
    await act(async () => {
      fireEvent.click(btn);
    });

    expect(screen.getByText(/unsupported media type/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /transcribe.*script/i }),
    ).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /transcribe.*script/i }));
    });
    // Second transcribe POST + the auto-fill PATCH that writes the newly
    // generated transcript into the post's Script field.
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(screen.getByText('second try')).toBeInTheDocument();
  });

  it('clears the pending poll when the video changes (no leaked timer / stale write)', async () => {
    // First video: 202 then a (never-reached) 200. The poll is scheduled but
    // we swap the videoId before it fires.
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(202, { status: 'processing' }))
      .mockResolvedValue(jsonResponse(200, { transcript: 'stale-transcript' }));

    const view = renderViewer('creator-async-3a');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /transcribe.*script/i }));
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Swap the underlying video — the reset effect must cancel the scheduled
    // poll so the stale 200 never lands on the new video.
    view.rerender(
      withToast(
        <ReferenceVideoViewer
          open
          onClose={() => {}}
          postId="post_test"
          snapshot={snapshot}
          referenceType="PUBLIC_CREATOR_VIDEO"
          referenceVideoId="creator-async-3b"
          onUnlink={async () => true}
        />,
      ),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    // The cancelled poll never re-POSTed, and the stale transcript never shows.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('stale-transcript')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /transcribing…/i }),
    ).not.toBeInTheDocument();
  });
});

describe('<ReferenceVideoViewer /> — TREND_VIDEO transcript support', () => {
  // Regression coverage for the bug: the transcript button used to be
  // permanently disabled for TREND_VIDEO references with a "Transcripts are
  // only available for creator videos" helper line, even though TrendVideo
  // rows carry the same mediaUrl/postUrl/transcript columns as
  // PublicCreatorVideo. The route now dispatches on referenceType instead.
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders an ENABLED transcript button for a TREND_VIDEO reference, with no "unsupported" text', () => {
    renderViewer('trend-1', 'TREND_VIDEO');

    const btn = screen.getByRole('button', { name: /transcribe.*script/i });
    expect(btn).not.toBeDisabled();
    expect(
      screen.queryByText(/transcripts are only available/i),
    ).not.toBeInTheDocument();
  });

  it('POSTs referenceType: "TREND_VIDEO" when requesting a TrendVideo transcript', async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { transcript: 'trend hello' }))
      .mockResolvedValue(jsonResponse(200, {}));

    renderViewer('trend-2', 'TREND_VIDEO');

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /transcribe.*script/i }),
      );
    });

    expect(fetchSpy.mock.calls[0][0]).toBe('/api/transcribe');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body as string)).toEqual({
      videoId: 'trend-2',
      referenceType: 'TREND_VIDEO',
    });
    expect(screen.getByText('trend hello')).toBeInTheDocument();
  });
});
