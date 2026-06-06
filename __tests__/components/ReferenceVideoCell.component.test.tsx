// @vitest-environment jsdom
/**
 * ReferenceVideoCell — React Testing Library component test.
 *
 * Two visual states wrapped in a single component:
 *   1. UNLINKED — "+ Add reference" chip → opens InspirationPickerPanel.
 *   2. LINKED   — thumbnail + title + "×" unlink button.
 *
 * Coverage focuses on the cell's local wiring (NOT the picker panel, NOT
 * the viewer modal — those are dynamic imports that don't load until first
 * interaction). The cell's responsibilities:
 *   - Render "+ Add reference" when unlinked.
 *   - Render thumb + truncated title when linked + valid snapshot.
 *   - Render disabled body button + opacity-70 wrapper for malformed snapshot.
 *   - × click fires PATCH /api/posts/[id]/reference-video { type: null }
 *     and optimistically calls onChange({ type: null }).
 *   - On failed PATCH the optimistic change is rolled back via a second
 *     onChange call carrying the previous link.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReferenceVideoCell } from '@/components/posts/ReferenceVideoCell';
import { ToastProvider } from '@/lib/toast-context';
import type { ReactNode } from 'react';

function withToast(node: ReactNode) {
  return <ToastProvider>{node}</ToastProvider>;
}

// Shape mirrors lib/planner/reference-video.ts > ReferenceVideoSnapshot.
// decodeSnapshot REQUIRES a string `createdAt` — without it the snapshot
// is treated as malformed and the cell falls back to the unavailable state.
const linkedSnapshot = {
  title: 'Cool dance trend showing the new transition',
  thumbnailUrl: 'https://example.com/thumb.jpg',
  videoUrl: 'https://tiktok.com/@x/video/12345',
  postUrl: null,
  platform: 'TIKTOK',
  createdAt: '2026-05-01T00:00:00.000Z',
};

const linkedPost = {
  id: 'post-1',
  referenceVideoType: 'TREND_VIDEO' as const,
  referenceVideoId: 'trend-42',
  referenceVideoSnapshot: linkedSnapshot,
};

const unlinkedPost = {
  id: 'post-2',
  referenceVideoType: null,
  referenceVideoId: null,
  referenceVideoSnapshot: null,
};

describe('<ReferenceVideoCell /> — unlinked state', () => {
  it('renders the "+ Add reference" chip', () => {
    render(
      withToast(<ReferenceVideoCell post={unlinkedPost} onChange={() => {}} />),
    );

    const chip = screen.getByRole('button', { name: /add reference/i });
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveTextContent(/add reference/i);
  });

  it('does NOT render the linked-state × unlink button', () => {
    render(
      withToast(<ReferenceVideoCell post={unlinkedPost} onChange={() => {}} />),
    );

    expect(
      screen.queryByRole('button', { name: /remove reference/i }),
    ).not.toBeInTheDocument();
  });
});

describe('<ReferenceVideoCell /> — linked state, well-formed snapshot', () => {
  it('renders a truncated title from the snapshot', () => {
    render(
      withToast(<ReferenceVideoCell post={linkedPost} onChange={() => {}} />),
    );

    // truncateTitle defaults to 22 chars + ellipsis when overflow.
    // "Cool dance trend showing the new transition" → "Cool dance trend showi…"
    expect(screen.getByText(/Cool dance trend/)).toBeInTheDocument();
  });

  it('renders the thumbnail <img> with the snapshot URL', () => {
    render(
      withToast(<ReferenceVideoCell post={linkedPost} onChange={() => {}} />),
    );

    const img = document.querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://example.com/thumb.jpg');
  });

  it('renders the × unlink button', () => {
    render(
      withToast(<ReferenceVideoCell post={linkedPost} onChange={() => {}} />),
    );

    const unlinkBtn = screen.getByRole('button', { name: /remove reference video/i });
    expect(unlinkBtn).toBeInTheDocument();
  });
});

describe('<ReferenceVideoCell /> — × unlink wiring', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as Response);
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('clicking × calls onChange({ type:null }) optimistically and then PATCHes the API', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(
      withToast(<ReferenceVideoCell post={linkedPost} onChange={onChange} />),
    );

    await user.click(screen.getByRole('button', { name: /remove reference video/i }));

    // 1st onChange = optimistic clear.
    expect(onChange).toHaveBeenCalledWith('post-1', {
      type: null,
      referenceVideoId: null,
      snapshot: null,
    });

    // PATCH fires with the right URL + body.
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/posts/post-1/reference-video');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body as string)).toEqual({
      type: null,
      referenceVideoId: null,
    });
  });

  it('rolls back the optimistic change on a 500 from the API', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ error: 'kaboom' }),
    } as Response);

    render(
      withToast(<ReferenceVideoCell post={linkedPost} onChange={onChange} />),
    );

    await user.click(screen.getByRole('button', { name: /remove reference video/i }));

    // First call = optimistic clear, second call = rollback with original link.
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
    expect(onChange).toHaveBeenNthCalledWith(1, 'post-1', {
      type: null,
      referenceVideoId: null,
      snapshot: null,
    });
    // Rollback uses the DECODED snapshot (what was rendered), not the raw
    // object — the cell only ever holds the decoded form in scope.
    expect(onChange).toHaveBeenNthCalledWith(2, 'post-1', {
      type: 'TREND_VIDEO',
      referenceVideoId: 'trend-42',
      snapshot: linkedSnapshot,
    });
  });

  it('fires onPendingChange(true) then onPendingChange(false) around the PATCH', async () => {
    const onChange = vi.fn();
    const onPendingChange = vi.fn();
    const user = userEvent.setup();

    render(
      withToast(
        <ReferenceVideoCell
          post={linkedPost}
          onChange={onChange}
          onPendingChange={onPendingChange}
        />,
      ),
    );

    await user.click(screen.getByRole('button', { name: /remove reference video/i }));

    await waitFor(() => expect(onPendingChange).toHaveBeenCalledTimes(2));
    expect(onPendingChange).toHaveBeenNthCalledWith(1, 'post-1', true);
    expect(onPendingChange).toHaveBeenNthCalledWith(2, 'post-1', false);
  });
});

describe('<ReferenceVideoCell /> — malformed snapshot', () => {
  const malformedPost = {
    id: 'post-3',
    referenceVideoType: 'TREND_VIDEO' as const,
    referenceVideoId: 'trend-bad',
    // Unparseable (decodeSnapshot returns null for this).
    referenceVideoSnapshot: { not: 'a-real-snapshot' },
  };

  it('renders the chip as aria-disabled with a removal-only affordance', () => {
    render(
      withToast(
        <ReferenceVideoCell post={malformedPost} onChange={() => {}} />,
      ),
    );

    // The body button is aria-disabled because we can't open a viewer.
    const body = screen.getByRole('button', { name: /reference video unavailable/i });
    expect(body).toHaveAttribute('aria-disabled', 'true');

    // The × button is still operable so the row isn't permanently stuck.
    expect(
      screen.getByRole('button', { name: /remove reference video/i }),
    ).toBeInTheDocument();
  });
});
