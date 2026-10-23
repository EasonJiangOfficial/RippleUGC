// @vitest-environment jsdom
/**
 * TrendingNowSection — React Testing Library component test.
 *
 * Covers the client-side pagination wired into the section:
 *   - Only PAGE_SIZE (10) cards render per page even when the API returns more.
 *   - Chevron buttons disable at the first/last page edges.
 *   - Changing the selectedNiche prop resets pagination back to page 1.
 *
 * The trending feed API is mocked via vi.stubGlobal('fetch', ...) — the
 * component itself paginates locally, so the mock just needs to return a
 * deterministic items array.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TrendingNowSection } from '@/components/inspiration/TrendingNowSection';

// Each tile renders CopyLinkButton, which calls useToast() — provide a stub so
// the section renders without a real ToastProvider in the test tree.
vi.mock('@/lib/toast-context', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  }),
}));

interface MockTrendingItem {
  id: string;
  platform: 'INSTAGRAM' | 'TIKTOK' | 'YOUTUBE';
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  velocity: number;
  trendScore: number;
  direction: 'rising' | 'played-out' | 'steady';
}

/** Build N synthetic trending items so we can assert on page slicing. */
function buildItems(count: number): MockTrendingItem[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `item-${i + 1}`,
    platform: 'TIKTOK',
    creatorHandle: `creator${i + 1}`,
    caption: null,
    hook: `Hook ${i + 1}`,
    format: 'Reaction',
    thumbnailUrl: null, // null → falls back to <Play /> icon, no img load
    postUrl: `https://example.com/${i + 1}`,
    viewCount: 1000 + i,
    velocity: 100 + i,
    trendScore: 50 + i,
    direction: 'rising',
  }));
}

/** Install a fetch mock that always returns the given items list. */
function mockTrendingFetch(items: MockTrendingItem[]): void {
  const json = vi.fn().mockResolvedValue({ items });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json,
    } as unknown as Response),
  );
}

/** Install a fetch mock that records the URLs it was called with. */
function mockTrendingFetchCapturingUrls(
  items: MockTrendingItem[],
): { calls: string[]; fetchMock: ReturnType<typeof vi.fn> } {
  const calls: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    calls.push(typeof input === 'string' ? input : input.toString());
    return {
      ok: true,
      json: vi.fn().mockResolvedValue({ items }),
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

describe('<TrendingNowSection /> — client-side pagination', () => {
  beforeEach(() => {
    // Default mock — overridden per-test where needed.
    mockTrendingFetch(buildItems(25));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('renders only PAGE_SIZE (8) cards on a single page when more items exist', async () => {
    render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    // Wait for the fetch + first render to land (loading skeleton goes away
    // once items are populated).
    await waitFor(() => {
      expect(screen.getByText('@creator1')).toBeInTheDocument();
    });

    // ⚠️ RE-EXPRESSED 2026-08-28. PAGE_SIZE moved 10 -> 8 (owner: *"make the
    // load limit for this section on the inspo page 8 vids"*). 8 also fills the
    // 4-across grid exactly, so page 1 has no ragged tail.
    // 25 items total → page 1 shows creator1..creator8 only.
    expect(screen.getByText('@creator1')).toBeInTheDocument();
    expect(screen.getByText('@creator8')).toBeInTheDocument();
    expect(screen.queryByText('@creator9')).not.toBeInTheDocument();
    expect(screen.queryByText('@creator25')).not.toBeInTheDocument();

    // And the page label reflects 25 items / 10 per page = 3 pages.
    expect(screen.getByText('Page 1 of 4')).toBeInTheDocument();
  });

  it('disables the Previous button on page 1 and the Next button on the last page', async () => {
    // 15 items → 2 pages total, so the boundary cases are easy to drive.
    mockTrendingFetch(buildItems(15));

    const user = userEvent.setup();
    render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => {
      expect(screen.getByText('@creator1')).toBeInTheDocument();
    });

    const prev = screen.getByRole('button', { name: 'Previous page' });
    const next = screen.getByRole('button', { name: 'Next page' });

    // Page 1: Previous disabled, Next enabled.
    expect(prev).toBeDisabled();
    expect(next).toBeEnabled();
    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();

    // Advance to the last page.
    await user.click(next);

    expect(screen.getByText('Page 2 of 2')).toBeInTheDocument();
    expect(prev).toBeEnabled();
    expect(next).toBeDisabled();

    // Page 2 should show creator11..creator15 — first-page items are gone.
    expect(screen.getByText('@creator9')).toBeInTheDocument();
    expect(screen.getByText('@creator15')).toBeInTheDocument();
    expect(screen.queryByText('@creator1')).not.toBeInTheDocument();
  });

  it('resets to page 1 when the selectedNiche prop changes', async () => {
    mockTrendingFetch(buildItems(25));

    const user = userEvent.setup();
    const { rerender } = render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => {
      expect(screen.getByText('@creator1')).toBeInTheDocument();
    });

    // Move off page 1 → page 2.
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('Page 2 of 4')).toBeInTheDocument();
    expect(screen.getByText('@creator9')).toBeInTheDocument();

    // Niche flips — re-render with a new selectedNiche. The component's
    // useEffect should re-fetch and snap pagination back to page 1.
    await act(async () => {
      rerender(
        <TrendingNowSection
          selectedNiche="fitness"
          selectedNicheName="Fitness"
        />,
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Page 1 of 4')).toBeInTheDocument();
    });

    // Page 1 items visible again; page 2 items gone.
    expect(screen.getByText('@creator1')).toBeInTheDocument();
    expect(screen.queryByText('@creator11')).not.toBeInTheDocument();
  });
});

describe('<TrendingNowSection /> — Daily / Weekly / All recency filter', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults to Weekly and requests recencyDays=7 on mount', async () => {
    const { calls } = mockTrendingFetchCapturingUrls(buildItems(5));

    render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => expect(calls.length).toBeGreaterThan(0));

    expect(calls[0]).toContain('recencyDays=7');
    const weeklyBtn = screen.getByRole('tab', { name: 'Weekly' });
    expect(weeklyBtn).toHaveAttribute('aria-selected', 'true');
  });

  it('refetches with recencyDays=1 when Daily is selected', async () => {
    const { calls } = mockTrendingFetchCapturingUrls(buildItems(5));
    const user = userEvent.setup();

    render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const initialCallCount = calls.length;

    await user.click(screen.getByRole('tab', { name: 'Daily' }));

    await waitFor(() => expect(calls.length).toBeGreaterThan(initialCallCount));
    expect(calls.at(-1)).toContain('recencyDays=1');
  });

  it('omits recencyDays from the query string when All is selected', async () => {
    const { calls } = mockTrendingFetchCapturingUrls(buildItems(5));
    const user = userEvent.setup();

    render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const initialCallCount = calls.length;

    await user.click(screen.getByRole('tab', { name: 'All' }));

    await waitFor(() => expect(calls.length).toBeGreaterThan(initialCallCount));
    expect(calls.at(-1)).not.toContain('recencyDays');
  });

  it('resets pagination to page 1 when the recency filter changes', async () => {
    mockTrendingFetchCapturingUrls(buildItems(25));
    const user = userEvent.setup();

    render(
      <TrendingNowSection selectedNiche={null} selectedNicheName={null} />,
    );

    await waitFor(() => {
      expect(screen.getByText('@creator1')).toBeInTheDocument();
    });

    // Move off page 1 → page 2.
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(screen.getByText('Page 2 of 4')).toBeInTheDocument();

    // Flip the recency filter — pagination should snap back to page 1.
    await user.click(screen.getByRole('tab', { name: 'Daily' }));

    await waitFor(() => {
      expect(screen.getByText('Page 1 of 4')).toBeInTheDocument();
    });
    expect(screen.getByText('@creator1')).toBeInTheDocument();
    expect(screen.queryByText('@creator11')).not.toBeInTheDocument();
  });
});
