// @vitest-environment jsdom
/**
 * Brand Payments page — wrong-cycle guardrail.
 *
 * Real production incident (see CLAUDE.md): payday auto-creates the NEXT pay
 * cycle. The cycle list sorts periodEnd-DESC, so the brand-new, nearly-empty
 * cycle renders as the TOP row while the actually-completed cycle sits OPEN
 * right below it. A brand pressed "Snapshot views now" and "Close Pay Cycle &
 * Pay" on the wrong (brand-new) row with nothing warning them.
 *
 * This suite covers the client-side guardrail added in
 * app/brand/payments/page.tsx: findWrongCycleSuggestion + the two click
 * guards (handleSnapshotClick, handleCloseCycleClick) + the warning modal's
 * primary/secondary routing. No API changes — everything here is pure
 * fetch-call assertions against a stubbed fetch.
 *
 * Deterministic: fetch is fully stubbed, system clock is pinned via
 * vi.setSystemTime so the 48h/periodEnd-vs-now math is exact.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ToastProvider } from '@/lib/toast-context';
import { ToastWrapper } from '@/components/ui/ToastWrapper';
import BrandPaymentsPage from '@/app/brand/payments/page';

// framer-motion passthrough (same pattern as BrandPaymentsAutoCycles suite):
// cached per tag so re-renders never remount the subtree.
vi.mock('framer-motion', () => {
  const React = require('react');
  const cache = new Map<string, unknown>();
  const passthrough = (tag: string) => {
    if (!cache.has(tag)) {
      cache.set(
        tag,
        function Motion({ children, ...props }: Record<string, unknown>) {
          const {
            initial: _i,
            animate: _a,
            exit: _e,
            transition: _t,
            whileHover: _wh,
            whileTap: _wt,
            layout: _l,
            ...rest
          } = props as Record<string, unknown>;
          return React.createElement(tag, rest, children as never);
        },
      );
    }
    return cache.get(tag);
  };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

interface RecordedCall {
  url: string;
  method: string;
}

interface Cycle {
  id: string;
  campaignId: string;
  frequency: string;
  periodStart: string;
  periodEnd: string;
  status: string;
  totalAmount: number;
  totalOwed: number;
  closedAt: string | null;
  campaign: { name: string; color: string };
  entries: unknown[];
  latestViewSnapshot: null;
}

// "Now" pinned to the morning of the incident: 2026-07-10, 09:00 UTC.
const NOW = new Date('2026-07-10T09:00:00.000Z');

function makeCycle(overrides: Partial<Cycle> & { id: string }): Cycle {
  return {
    campaignId: 'camp-1',
    frequency: 'WEEKLY',
    periodStart: '2026-07-01T00:00:00.000Z',
    periodEnd: '2026-07-08T00:00:00.000Z',
    status: 'OPEN',
    totalAmount: 0,
    totalOwed: 0,
    closedAt: null,
    campaign: { name: 'Test Campaign', color: '#3b82f6' },
    entries: [],
    latestViewSnapshot: null,
    ...overrides,
  };
}

// Target T: just started this morning (9h ago), 2 creators / 937 views / $0 —
// mirrors the incident's brand-new cycle.
const CYCLE_T = makeCycle({
  id: 'cycle-t',
  periodStart: '2026-07-10T00:00:00.000Z',
  periodEnd: '2026-07-20T00:00:00.000Z',
  status: 'OPEN',
  totalOwed: 0,
});
const T_RANGE = 'Jul 10 to Jul 20, 2026';

// Completed cycle O: ended yesterday, still OPEN, ~$9.2K owed — mirrors the
// incident's actually-completed ~922k-view cycle.
const CYCLE_O = makeCycle({
  id: 'cycle-o',
  periodStart: '2026-06-30T00:00:00.000Z',
  periodEnd: '2026-07-09T00:00:00.000Z',
  status: 'OPEN',
  totalOwed: 9220.5,
});
const O_RANGE = 'Jun 30 to Jul 9, 2026';

let fetchCalls: RecordedCall[];
let payCyclesList: Cycle[];

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    fetchCalls.push({ url, method });
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;

    if (url.startsWith('/api/brand/campaigns')) {
      return json([
        { id: 'camp-1', name: 'Test Campaign', payCycleFrequency: null, isProgramCampaign: true },
      ]);
    }
    if (url.startsWith('/api/brand/campaign')) {
      return json({});
    }
    if (url.startsWith('/api/brand/payments')) {
      return json({
        payments: [],
        summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 },
      });
    }
    if (/\/api\/brand\/pay-cycles\/[^/]+\/roster$/.test(url)) {
      return json({ cycle: { id: 'x' }, mode: 'live', creators: [] });
    }
    if (/\/api\/brand\/pay-cycles\/[^/]+\/snapshot$/.test(url)) {
      return json({});
    }
    if (/\/api\/brand\/pay-cycles\/[^/]+\/close$/.test(url)) {
      return json({});
    }
    if (url.startsWith('/api/brand/pay-cycles')) {
      return json(payCyclesList);
    }
    if (url.startsWith('/api/stripe/connect/funding-source/balance')) {
      return json({ available: false });
    }
    return json({});
  });
}

function renderPage() {
  return render(
    <ToastProvider>
      <ToastWrapper />
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

/** Expand a pay-cycle row identified by its rendered date range. */
async function expandCycleRow(rangeText: string) {
  const matches = await screen.findAllByText(rangeText);
  const toggle = matches.map((el) => el.closest('button')).find(Boolean);
  if (!toggle) throw new Error(`No row toggle found for "${rangeText}"`);
  fireEvent.click(toggle);
}

function snapshotButton() {
  return screen.getByRole('button', { name: /snapshot views now/i });
}

function closeCycleButton() {
  // The label is now dynamic: "Close Cycle + Pay Creators" when the brand has an
  // ACTIVE Connect funding source, else plain "Close Cycle". This test's fetch
  // mock returns no active funding source, so it renders "Close Cycle".
  return screen.getByRole('button', { name: /close cycle/i });
}

function snapshotCalls() {
  return fetchCalls.filter(
    (c) => c.method === 'POST' && /\/snapshot$/.test(c.url),
  );
}

beforeEach(() => {
  fetchCalls = [];
  payCyclesList = [CYCLE_T, CYCLE_O];
  vi.setSystemTime(NOW);
  vi.stubGlobal('fetch', stubFetch());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('BrandPaymentsPage — wrong-cycle guardrail: snapshot path', () => {
  it('a trapped target shows the warning and does NOT fire the snapshot POST', async () => {
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());

    expect(await screen.findByText('Wrong cycle?')).toBeTruthy();
    expect(snapshotCalls()).toHaveLength(0);

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(T_RANGE);
    expect(dialog.textContent).toContain('Jul 10, 2026'); // T started date
    expect(dialog.textContent).toContain(O_RANGE);
  });

  it('primary "Snapshot {O} instead" POSTs exactly O\'s snapshot endpoint, never T\'s', async () => {
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());
    await screen.findByText('Wrong cycle?');

    fireEvent.click(
      screen.getByRole('button', { name: `Snapshot ${O_RANGE} instead` }),
    );

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${CYCLE_O.id}/snapshot`,
      ]);
    });
    expect(
      snapshotCalls().some((c) => c.url.includes(CYCLE_T.id)),
    ).toBe(false);
  });

  it('secondary "Continue with this cycle" POSTs exactly T\'s snapshot endpoint', async () => {
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());
    await screen.findByText('Wrong cycle?');

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with this cycle' }),
    );

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${CYCLE_T.id}/snapshot`,
      ]);
    });
  });
});

describe('BrandPaymentsPage — wrong-cycle guardrail: close path', () => {
  it('a trapped target shows the warning BEFORE the close-confirm modal opens', async () => {
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(closeCycleButton());

    expect(await screen.findByText('Wrong cycle?')).toBeTruthy();
    // The existing close-confirm modal must not be open yet.
    expect(screen.queryByText('Close pay cycle & pay?')).toBeNull();
  });

  it('primary swaps the close target to O — the confirm modal then shows O\'s total', async () => {
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(closeCycleButton());
    await screen.findByText('Wrong cycle?');

    fireEvent.click(
      screen.getByRole('button', { name: `Close ${O_RANGE} instead` }),
    );

    await screen.findByText('Close pay cycle & pay?');
    const confirmDialog = screen.getByRole('dialog');
    // O's totalOwed (9220.50), not T's (0.00).
    expect(confirmDialog.textContent).toContain('9,220.50');
    expect(confirmDialog.textContent).not.toContain('$0.00');
  });

  it('secondary continues with T — the confirm modal shows T\'s total ($0.00)', async () => {
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(closeCycleButton());
    await screen.findByText('Wrong cycle?');

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue with this cycle' }),
    );

    await screen.findByText('Close pay cycle & pay?');
    const confirmDialog = screen.getByRole('dialog');
    expect(confirmDialog.textContent).toContain('$0.00');
    expect(confirmDialog.textContent).not.toContain('9,220.50');
  });
});

describe('BrandPaymentsPage — wrong-cycle guardrail: negative cases', () => {
  it('clicking snapshot directly on the completed cycle O fires the POST immediately, no warning', async () => {
    renderPage();
    await expandCycleRow(O_RANGE);
    fireEvent.click(snapshotButton());

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${CYCLE_O.id}/snapshot`,
      ]);
    });
    expect(screen.queryByText('Wrong cycle?')).toBeNull();
  });

  it('no warning when the target cycle started more than 48h ago', async () => {
    const oldStart = makeCycle({
      id: 'cycle-old',
      periodStart: '2026-07-05T00:00:00.000Z', // 5 days before NOW
      periodEnd: '2026-07-20T00:00:00.000Z',
      status: 'OPEN',
      totalOwed: 0,
    });
    payCyclesList = [oldStart, CYCLE_O];
    renderPage();
    await expandCycleRow('Jul 5 to Jul 20, 2026');
    fireEvent.click(snapshotButton());

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${oldStart.id}/snapshot`,
      ]);
    });
    expect(screen.queryByText('Wrong cycle?')).toBeNull();
  });

  it('no warning when there is no qualifying open+completed cycle O (only T open)', async () => {
    payCyclesList = [CYCLE_T];
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${CYCLE_T.id}/snapshot`,
      ]);
    });
    expect(screen.queryByText('Wrong cycle?')).toBeNull();
  });

  it('a CLOSED past cycle is never suggested — no warning even though it "completed"', async () => {
    const closedO = makeCycle({
      id: 'cycle-o-closed',
      periodStart: '2026-06-30T00:00:00.000Z',
      periodEnd: '2026-07-09T00:00:00.000Z',
      status: 'CLOSED',
      totalOwed: 9220.5,
    });
    payCyclesList = [CYCLE_T, closedO];
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${CYCLE_T.id}/snapshot`,
      ]);
    });
    expect(screen.queryByText('Wrong cycle?')).toBeNull();
  });
});

describe('BrandPaymentsPage — wrong-cycle guardrail: boundaries', () => {
  it('O.periodEnd === now still counts as completed (trap fires)', async () => {
    const edgeO = makeCycle({
      id: 'cycle-o-edge',
      periodStart: '2026-06-30T00:00:00.000Z',
      periodEnd: NOW.toISOString(), // exactly now
      status: 'OPEN',
      totalOwed: 500,
    });
    payCyclesList = [CYCLE_T, edgeO];
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());

    expect(await screen.findByText('Wrong cycle?')).toBeTruthy();
    expect(snapshotCalls()).toHaveLength(0);
  });

  it('T.periodStart exactly 48h before now does NOT trap (strict <)', async () => {
    const exactlyEdgeT = makeCycle({
      id: 'cycle-t-edge',
      periodStart: new Date(NOW.getTime() - 48 * 60 * 60 * 1000).toISOString(),
      periodEnd: '2026-07-20T00:00:00.000Z',
      status: 'OPEN',
      totalOwed: 0,
    });
    payCyclesList = [exactlyEdgeT, CYCLE_O];
    renderPage();
    await expandCycleRow('Jul 8 to Jul 20, 2026');
    fireEvent.click(snapshotButton());

    await waitFor(() => {
      expect(snapshotCalls().map((c) => c.url)).toEqual([
        `/api/brand/pay-cycles/${exactlyEdgeT.id}/snapshot`,
      ]);
    });
    expect(screen.queryByText('Wrong cycle?')).toBeNull();
  });
});

describe('BrandPaymentsPage — wrong-cycle guardrail: multiple candidates', () => {
  it('suggests the LATEST-ending qualifying cycle when several qualify', async () => {
    const olderO = makeCycle({
      id: 'cycle-o-older',
      periodStart: '2026-06-01T00:00:00.000Z',
      periodEnd: '2026-06-30T00:00:00.000Z', // ended well before O
      status: 'OPEN',
      totalOwed: 100,
    });
    payCyclesList = [CYCLE_T, olderO, CYCLE_O];
    renderPage();
    await expandCycleRow(T_RANGE);
    fireEvent.click(snapshotButton());
    await screen.findByText('Wrong cycle?');

    // The suggested-instead button must reference O (latest periodEnd), not
    // the older candidate.
    expect(
      screen.getByRole('button', { name: `Snapshot ${O_RANGE} instead` }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', {
        name: 'Snapshot Jun 1 to Jun 30, 2026 instead',
      }),
    ).toBeNull();
  });
});
