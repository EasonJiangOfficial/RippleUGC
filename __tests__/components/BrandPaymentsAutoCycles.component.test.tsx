// @vitest-environment jsdom
/**
 * Brand Payments page — auto pay-cycle anchor settings + auto/manual
 * coexistence copy.
 *
 *  1. The anchor selector is frequency-aware: hidden for NONE, day-of-month
 *     (defaulting to the 1st) for MONTHLY, weekday (defaulting to Monday)
 *     for WEEKLY/BIWEEKLY.
 *  2. Saving payment settings persists the displayed anchor through PATCH
 *     /api/brand/campaign (save-what-you-see: an unset anchor saves the
 *     shown default).
 *  3. A stored anchor round-trips into the selector.
 *  4. The New Pay Cycle modal shows the auto-cycles helper line ONLY when
 *     the selected campaign has payCycleFrequency set (manual cycles stay
 *     for one-off windows).
 *  5. The Payments tab header exposes the Add Payment button.
 *
 * Deterministic: all network access is stubbed, no DB/Redis.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ToastProvider } from '@/lib/toast-context';
import { ToastWrapper } from '@/components/ui/ToastWrapper';
import BrandPaymentsPage from '@/app/brand/payments/page';

// framer-motion passthrough — CACHED per tag so re-renders never remount the
// subtree and wipe controlled input state (see the custom-cycle test).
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
  body: unknown;
}

let fetchCalls: RecordedCall[];
/** Per-test response for GET /api/brand/campaign (payment settings). */
let campaignSettings: Record<string, unknown>;
/** Per-test response for GET /api/brand/campaigns (modal campaign list). */
let campaignList: Array<Record<string, unknown>>;

function stubFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = init?.method ?? 'GET';
    fetchCalls.push({
      url,
      method,
      body: init?.body ? JSON.parse(init.body as string) : null,
    });
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;

    // Plural list endpoint must match BEFORE the singular settings endpoint.
    if (url.startsWith('/api/brand/campaigns')) {
      return json(campaignList);
    }
    if (url.startsWith('/api/brand/campaign')) {
      return json(campaignSettings);
    }
    if (url.startsWith('/api/brand/payments')) {
      return json({
        payments: [],
        summary: { totalPaid: 0, totalPending: 0, totalFailed: 0 },
      });
    }
    if (url.startsWith('/api/brand/pay-cycles')) {
      return json([]);
    }
    if (url.startsWith('/api/brand/creators')) {
      return json({ creators: [] });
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

/** The Pay Cycle frequency select is the one offering the None option. */
async function findFrequencySelect() {
  const noneOption = await screen.findByRole('option', { name: 'None' });
  return noneOption.closest('select') as HTMLSelectElement;
}

beforeEach(() => {
  fetchCalls = [];
  campaignSettings = {};
  campaignList = [
    { id: 'camp-1', name: 'Summer Campaign', payCycleFrequency: null },
  ];
  vi.stubGlobal('fetch', stubFetch());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('BrandPaymentsPage — pay-cycle anchor settings', () => {
  it('shows no anchor selector while the frequency is None', async () => {
    renderPage();
    await findFrequencySelect();
    expect(screen.queryByText('Cycle starts on')).toBeNull();
  });

  it('MONTHLY reveals the day-of-month anchor defaulting to the 1st, and saving persists it', async () => {
    renderPage();
    const frequencySelect = await findFrequencySelect();
    fireEvent.change(frequencySelect, { target: { value: 'MONTHLY' } });

    const anchorSelect = screen.getByLabelText(
      'Monthly cycle start day',
    ) as HTMLSelectElement;
    expect(anchorSelect.value).toBe('1');
    // 1-28 only: no 29/30/31 options exist.
    expect(anchorSelect.options).toHaveLength(28);

    fireEvent.change(anchorSelect, { target: { value: '15' } });
    fireEvent.click(
      screen.getByRole('button', { name: /save payment settings/i }),
    );

    await waitFor(() => {
      const patch = fetchCalls.find(
        (c) => c.method === 'PATCH' && c.url.startsWith('/api/brand/campaign'),
      );
      expect(patch).toBeTruthy();
      expect(patch?.body).toMatchObject({
        payCycleFrequency: 'MONTHLY',
        payCycleAnchorDay: 15,
      });
    });
  });

  it('WEEKLY reveals the weekday anchor defaulting to Monday, and saving persists the default', async () => {
    renderPage();
    const frequencySelect = await findFrequencySelect();
    fireEvent.change(frequencySelect, { target: { value: 'WEEKLY' } });

    const anchorSelect = screen.getByLabelText(
      'Weekly cycle start day',
    ) as HTMLSelectElement;
    expect(anchorSelect.value).toBe('1'); // Monday
    expect(
      Array.from(anchorSelect.options).map((o) => o.text)[0],
    ).toBe('Monday');

    fireEvent.click(
      screen.getByRole('button', { name: /save payment settings/i }),
    );

    await waitFor(() => {
      const patch = fetchCalls.find((c) => c.method === 'PATCH');
      expect(patch?.body).toMatchObject({
        payCycleFrequency: 'WEEKLY',
        payCycleAnchorWeekday: 1,
      });
    });
  });

  it('a stored anchor round-trips into the selector', async () => {
    campaignSettings = {
      payCycleFrequency: 'MONTHLY',
      payCycleAnchorDay: 22,
    };
    renderPage();
    const anchorSelect = (await screen.findByLabelText(
      'Monthly cycle start day',
    )) as HTMLSelectElement;
    expect(anchorSelect.value).toBe('22');
  });
});

describe('BrandPaymentsPage — auto/manual coexistence copy in the modal', () => {
  it('shows the auto-cycles helper line when the selected campaign has auto cycles on', async () => {
    campaignList = [
      { id: 'camp-1', name: 'Summer Campaign', payCycleFrequency: 'MONTHLY' },
    ];
    renderPage();
    const buttons = await screen.findAllByRole('button', {
      name: /new pay cycle/i,
    });
    fireEvent.click(buttons[0]);

    const campaignOption = await screen.findByRole('option', {
      name: 'Summer Campaign',
    });
    const campaignSelect = campaignOption.closest(
      'select',
    ) as HTMLSelectElement;
    fireEvent.change(campaignSelect, { target: { value: 'camp-1' } });

    expect(
      screen.getByText(
        /cycles are created automatically for this campaign; manual cycles are for one-off windows/i,
      ),
    ).toBeTruthy();
  });

  it('shows no helper line for a campaign without auto cycles', async () => {
    renderPage();
    const buttons = await screen.findAllByRole('button', {
      name: /new pay cycle/i,
    });
    fireEvent.click(buttons[0]);

    const campaignOption = await screen.findByRole('option', {
      name: 'Summer Campaign',
    });
    const campaignSelect = campaignOption.closest(
      'select',
    ) as HTMLSelectElement;
    fireEvent.change(campaignSelect, { target: { value: 'camp-1' } });

    expect(
      screen.queryByText(/cycles are created automatically for this campaign/i),
    ).toBeNull();
  });
});

describe('BrandPaymentsPage — Add Payment entry point', () => {
  it('the Payments tab header exposes Add Payment and opens the modal', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Payments' }));

    const addButtons = await screen.findAllByRole('button', {
      name: /add payment/i,
    });
    fireEvent.click(addButtons[0]);

    // The modal is open: its dialog title and creator picker are rendered.
    expect(await screen.findByLabelText('Creator')).toBeTruthy();
    expect(screen.getByLabelText('Amount in dollars')).toBeTruthy();
  });
});
