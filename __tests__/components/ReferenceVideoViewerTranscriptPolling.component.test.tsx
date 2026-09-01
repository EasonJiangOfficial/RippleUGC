// @vitest-environment jsdom
/**
 * ReferenceVideoViewer — async (worker-based) transcript polling + slideout
 * parity with the inspiration trending-video panels.
 *
 * The /api/transcribe route now answers one of three ways (shared contract):
 *   200 { transcript }            → ready (cached or produced inline).
 *   202 { status: "processing" }  → a worker job was enqueued; poll again.
 *   4xx/5xx { error }             → hard failure; stop.
 *
 * This file covers the 202 → 200 happy path: the button must enter the
 * "Transcribing…" state, show the honest progress line, re-POST the
 * same endpoint on the BACKING-OFF cadence in components/posts/
 * transcript-poll.ts, and render the transcript once a 200 lands. We drive
 * the poll with vitest fake timers.
 *
 * NB: a fresh fetch mock + a unique videoId per test keeps each case isolated
 * from the module-level transcriptCache (which persists across renders).
 */

import { transcribePollDelayMs } from '@/components/posts/transcript-poll';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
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

const DEFAULT_INSIGHTS = {
  viewCount: 1200,
  likeCount: 80,
  commentCount: 12,
  viewsPerHour: 40,
  engagementRate: 0.05,
  rank: null,
  caption: 'Creator skincare routine #glow',
  hashtags: ['glow'],
  postedAt: '2026-05-01T00:00:00.000Z',
  creatorHandle: 'skincarepro',
  followerCount: 10000,
  transcript: null,
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

/** InlineVideoPlayer probe + VideoInsightsPanel defaults — keep tests focused
 *  on transcript / stacking behaviour without failing on unrelated fetches. */
function installDefaultFetchBranches(fetchSpy: ReturnType<typeof vi.fn>) {
  fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/inspiration/video/') && url.includes('probe=1')) {
      return jsonResponse(200, { state: 'playable', reason: 'mirror' });
    }
    if (url.includes('/insights')) {
      return jsonResponse(200, DEFAULT_INSIGHTS);
    }
    // Fall through to per-test queued responses for /api/transcribe + PATCH.
    const next = fetchSpy.getMockImplementation();
    void next;
    // Use mockResolvedValueOnce queue if present; otherwise empty 200.
    // vi.fn with mockImplementation replaces once-queue — so we manually
    // check a side queue on the spy.
    const queued = (fetchSpy as unknown as { __queue?: Array<() => Response> }).__queue;
    if (queued && queued.length > 0) {
      return queued.shift()!();
    }
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      return jsonResponse(200, {});
    }
    return jsonResponse(200, {});
  });
}

function enqueue(fetchSpy: ReturnType<typeof vi.fn>, ...responses: Response[]) {
  const spy = fetchSpy as unknown as { __queue?: Array<() => Response> };
  spy.__queue = spy.__queue ?? [];
  for (const r of responses) spy.__queue.push(() => r);
}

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

describe('<ReferenceVideoViewer /> — stacking above PlannerSlideout', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    installDefaultFetchBranches(fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders the elevated SlideoutPanel (z-[111]) so it sits above the posting slideout', () => {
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
    expect(dialog.className).toMatch(/z-\[111\]/);
  });

  it('reuses VideoInsightsPanel + VideoTranscriptSection and omits add-to-campaign controls', async () => {
    renderViewer('parity-1');

    expect(screen.getByRole('dialog', { name: /reference video/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/performance/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/post details/i)).toBeInTheDocument();
    expect(screen.getByTestId('video-transcript-section')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /transcribe.*script/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /unlink/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view on/i })).toBeInTheDocument();
    expect(screen.queryByLabelText(/campaign/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add to auto poster/i })).not.toBeInTheDocument();
  });
});

describe('<ReferenceVideoViewer /> — async transcript polling', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    installDefaultFetchBranches(fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('polls after a 202 {processing} and renders the transcript on the next 200', async () => {
    // First POST → enqueued (202); second POST (after the 5s poll) → ready.
    enqueue(
      fetchSpy,
      jsonResponse(202, { status: 'processing' }),
      jsonResponse(200, { transcript: 'hello' }),
      jsonResponse(200, {}),
    );

    renderViewer('creator-async-1');

    // Let insights resolve under fake timers so the Transcribe button is
    // still offered (stored transcript is null).
    await act(async () => {
      await Promise.resolve();
    });

    const btn = screen.getByRole('button', { name: /transcribe.*script/i });

    // Click → first POST fires and resolves to 202. Flush the microtasks so
    // the component processes the response and schedules the poll.
    await act(async () => {
      fireEvent.click(btn);
    });

    // Spinner state + the honest progress line are visible, and the
    // endpoint was hit exactly once so far. (The disabled button's accessible
    // name flips to "Transcribing…" while the worker job is in flight.)
    expect(
      screen.getByRole('button', { name: /transcribing…/i }),
    ).toBeDisabled();
    // No fixed-duration promise: the old copy said "up to a minute" while
    // the window was two minutes and jobs routinely ran longer.
    expect(screen.getByRole('status')).toHaveTextContent(
      /transcribing your video/i,
    );
    expect(screen.getByRole('status')).not.toHaveTextContent(/minute/i);

    const transcribeCalls = fetchSpy.mock.calls.filter(
      (c) => c[0] === '/api/transcribe',
    );
    expect(transcribeCalls).toHaveLength(1);
    expect(JSON.parse(transcribeCalls[0][1].body as string)).toEqual({
      videoId: 'creator-async-1',
      referenceType: 'PUBLIC_CREATOR_VIDEO',
    });

    // No transcript yet.
    expect(screen.queryByText('hello')).not.toBeInTheDocument();

    // Advance past the FIRST backoff step (3s — tighter than the old flat 5s,
    // which made a ~3s job invisible for five seconds) → second POST fires
    // and returns 200.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(transcribePollDelayMs(0));
    });

    expect(screen.getByText('hello')).toBeInTheDocument();
    const patchCall = fetchSpy.mock.calls.find(
      (c) => c[0] === '/api/posts/post_test',
    );
    expect(patchCall?.[1]?.method).toBe('PATCH');
    expect(JSON.parse(patchCall?.[1]?.body as string)).toEqual({
      script: 'hello',
    });

    // Loop terminated: spinner gone, helper line cleared. With a transcript
    // on screen the generate button flips to "Use as Script" (apply without
    // re-spending ASR — late-enrichment follow-up on #1157).
    expect(
      screen.queryByRole('button', { name: /transcribing…/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /transcribe.*script/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /use as script/i }),
    ).toBeInTheDocument();
  });

  it('offers Use as Script for a stored insights transcript and PATCHes the post script', async () => {
    // Override insights to return a stored transcript — the generate button
    // must NOT be the only apply path (review finding on #1157).
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/inspiration/video/') && url.includes('probe=1')) {
        return jsonResponse(200, { state: 'playable', reason: 'mirror' });
      }
      if (url.includes('/insights')) {
        return jsonResponse(200, {
          ...DEFAULT_INSIGHTS,
          transcript: 'stored from enrichment',
        });
      }
      const queued = (fetchSpy as unknown as { __queue?: Array<() => Response> }).__queue;
      if (queued && queued.length > 0) return queued.shift()!();
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        return jsonResponse(200, {});
      }
      return jsonResponse(200, {});
    });

    renderViewer('creator-stored-1');

    // Insights resolve asynchronously — wait for the stored script + apply CTA.
    for (let i = 0; i < 20; i++) {
      if (screen.queryByText('stored from enrichment')) break;
      await act(async () => {
        await Promise.resolve();
      });
    }

    expect(screen.getByText('stored from enrichment')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /transcribe.*script/i }),
    ).not.toBeInTheDocument();
    const useBtn = screen.getByRole('button', { name: /use as script/i });

    await act(async () => {
      fireEvent.click(useBtn);
    });

    const patchCall = fetchSpy.mock.calls.find(
      (c) => c[0] === '/api/posts/post_test',
    );
    expect(patchCall?.[1]?.method).toBe('PATCH');
    expect(JSON.parse(patchCall?.[1]?.body as string)).toEqual({
      script: 'stored from enrichment',
    });
  });

  it('renders a multi-sentence transcript one sentence per line (display-only reflow)', async () => {
    enqueue(
      fetchSpy,
      jsonResponse(200, { transcript: 'Hello world. This is a test.' }),
      jsonResponse(200, {}),
    );

    renderViewer('creator-lines-1');

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /transcribe.*script/i }),
      );
    });

    // The rendered node's textContent must be the actual line-broken text —
    // removing the normalizeScriptSentences() call at the render site would
    // collapse this back to a single space-joined sentence and fail here.
    const el = screen.getByTestId('video-transcript-text');
    expect(el.textContent).toBe('Hello world.\nThis is a test.');
  });

  it('stops polling and surfaces the error on a 4xx during polling', async () => {
    enqueue(
      fetchSpy,
      jsonResponse(202, { status: 'processing' }),
      jsonResponse(415, { error: 'Unsupported media type.' }),
    );

    renderViewer('creator-async-2');

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /transcribe.*script/i }));
    });

    const transcribeCallsBefore = fetchSpy.mock.calls.filter(
      (c) => c[0] === '/api/transcribe',
    ).length;
    expect(transcribeCallsBefore).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(
      fetchSpy.mock.calls.filter((c) => c[0] === '/api/transcribe'),
    ).toHaveLength(2);
    expect(screen.getByText(/unsupported media type/i)).toBeInTheDocument();
    // Spinner off and no further polls happen even after more time passes.
    expect(
      screen.queryByRole('button', { name: /transcribing…/i }),
    ).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(
      fetchSpy.mock.calls.filter((c) => c[0] === '/api/transcribe'),
    ).toHaveLength(2);
  });

  it('a 429 asr_budget_exhausted denial shows the honest capacity message and disables the button (no guaranteed-no-op retry)', async () => {
    enqueue(
      fetchSpy,
      jsonResponse(429, {
        error: 'Transcription is temporarily at capacity. Please try again later.',
        code: 'asr_budget_exhausted',
        retryAt: '2026-07-26T00:00:00.000Z',
      }),
    );

    renderViewer('creator-budget-1');

    await act(async () => {
      await Promise.resolve();
    });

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
    expect(
      fetchSpy.mock.calls.filter((c) => c[0] === '/api/transcribe'),
    ).toHaveLength(1);
  });

  it('a genuine 4xx failure (not budget-exhausted) leaves the button enabled for a real retry', async () => {
    enqueue(
      fetchSpy,
      jsonResponse(415, { error: 'Unsupported media type.' }),
      jsonResponse(200, { transcript: 'second try' }),
      jsonResponse(200, {}),
    );

    renderViewer('creator-genuine-fail-1');

    await act(async () => {
      await Promise.resolve();
    });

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
    expect(
      fetchSpy.mock.calls.filter((c) => c[0] === '/api/transcribe'),
    ).toHaveLength(2);
    expect(screen.getByText('second try')).toBeInTheDocument();
  });

  it('clears the pending poll when the video changes (no leaked timer / stale write)', async () => {
    // First video: 202 then a (never-reached) 200. The poll is scheduled but
    // we swap the videoId before it fires.
    enqueue(
      fetchSpy,
      jsonResponse(202, { status: 'processing' }),
      jsonResponse(200, { transcript: 'stale-transcript' }),
    );

    const view = renderViewer('creator-async-3a');

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /transcribe.*script/i }));
    });
    expect(
      fetchSpy.mock.calls.filter((c) => c[0] === '/api/transcribe'),
    ).toHaveLength(1);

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
    expect(
      fetchSpy.mock.calls.filter((c) => c[0] === '/api/transcribe'),
    ).toHaveLength(1);
    expect(screen.queryByText('stale-transcript')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /transcribing…/i }),
    ).not.toBeInTheDocument();
  });
});

describe('<ReferenceVideoViewer /> — TREND_VIDEO transcript support', () => {
  // Regression coverage for the bug: the transcript button used to be
  // permanently disabled for TREND_VIDEO references with a "unsupported"
  // helper line. The route now dispatches on referenceType instead.
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    installDefaultFetchBranches(fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders an ENABLED transcript button for a TREND_VIDEO reference, with no "unsupported" text', async () => {
    renderViewer('trend-1', 'TREND_VIDEO');

    await act(async () => {
      await Promise.resolve();
    });

    const btn = screen.getByRole('button', { name: /transcribe.*script/i });
    expect(btn).not.toBeDisabled();
    expect(
      screen.queryByText(/transcripts are only available/i),
    ).not.toBeInTheDocument();
  });

  it('POSTs referenceType: "TREND_VIDEO" when requesting a TrendVideo transcript', async () => {
    enqueue(
      fetchSpy,
      jsonResponse(200, { transcript: 'trend hello' }),
      jsonResponse(200, {}),
    );

    renderViewer('trend-2', 'TREND_VIDEO');

    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: /transcribe.*script/i }),
      );
    });

    const transcribeCall = fetchSpy.mock.calls.find((c) => c[0] === '/api/transcribe');
    expect(transcribeCall).toBeTruthy();
    expect(JSON.parse(transcribeCall?.[1].body as string)).toEqual({
      videoId: 'trend-2',
      referenceType: 'TREND_VIDEO',
    });
    expect(screen.getByText('trend hello')).toBeInTheDocument();
  });
});
