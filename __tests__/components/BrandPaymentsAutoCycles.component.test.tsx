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
 *     the selected campaign is the brand's program campaign AND has
 *     payCycleFrequency set (manual cycles stay for one-off windows;
 *     creator copies inherit the frequency for display but never mint
 *     auto cycles).
 *  5. Saving payment settings refetches the campaigns list, so a frequency
 *     change shows the helper in the same session without a reload.
 *  6. The Payments tab header exposes the Add Payment button.
 *
 *
 * The pickers are the app's standard dropdown (components/ui/SelectField,
 * owner 2026-10-29: "the ui need to match"), not native <select>s, so the
 * tests open the trigger and click the option instead of fireEvent.change.
 *
 * Deterministic: all network access is stubbed, no DB/Redis.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  fireEvent,
  waitFor,
  act,
  within,
} from '@testing-library/react';
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from '@/__tests__/helpers/select-field';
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

/** The Payment Settings frequency dropdown (it starts on None). */
async function findFrequencySelect() {
  const trigger = await screen.findByLabelText('Frequency');
  expect(selectedText(trigger)).toBe('None');
  return trigger;
}

beforeEach(() => {
  fetchCalls = [];
  campaignSettings = {};
  campaignList = [
    {
      id: 'camp-1',
      name: 'Summer Campaign',
      payCycleFrequency: null,
      isProgramCampaign: true,
    },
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
    await pickOption(frequencySelect, 'Monthly');

    const anchorSelect = screen.getByLabelText('Monthly cycle start day');
    expect(selectedText(anchorSelect)).toBe('The 1st of each month');
    // 1-28 only: no 29/30/31 options exist.
    const options = openOptions(anchorSelect);
    expect(options).toHaveLength(28);
    expect(options[27].textContent?.trim()).toBe('The 28th of each month');

    fireEvent.click(screen.getByRole('option', { name: 'The 15th of each month' }));
    expect(selectedText(anchorSelect)).toBe('The 15th of each month');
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
    await pickOption(frequencySelect, 'Weekly');

    const anchorSelect = screen.getByLabelText('Weekly cycle start day');
    expect(selectedText(anchorSelect)).toBe('Monday');
    expect(openOptions(anchorSelect)[0].textContent?.trim()).toBe('Monday');
    closeOptions();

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
    const anchorSelect = await screen.findByLabelText('Monthly cycle start day');
    await waitFor(() =>
      expect(selectedText(anchorSelect)).toBe('The 22nd of each month'),
    );
  });
});

/** Open the New Pay Cycle modal and return its UGC deal dropdown, which
 * starts on the "Select UGC deal..." placeholder. */
async function openNewCycleModal() {
  const buttons = await screen.findAllByRole('button', {
    name: /new pay cycle/i,
  });
  fireEvent.click(buttons[0]);
  const dialog = await screen.findByRole('dialog');
  const trigger = within(dialog).getByLabelText('UGC Deal');
  expect(selectedText(trigger)).toBe('Select UGC deal...');
  return trigger;
}

/** Deal rows render DealOptionRow (logo tile + name), so match the name's end. */
const SUMMER = /Summer Campaign$/;
const SUMMER_COPY = /Summer Campaign \(Alice\)$/;

describe('BrandPaymentsPage — auto/manual coexistence copy in the modal', () => {
  it('shows the auto-cycles helper line when the selected campaign has auto cycles on', async () => {
    campaignList = [
      {
        id: 'camp-1',
        name: 'Summer Campaign',
        payCycleFrequency: 'MONTHLY',
        isProgramCampaign: true,
      },
    ];
    renderPage();
    const campaignSelect = await openNewCycleModal();
    await pickOption(campaignSelect, SUMMER);

    expect(
      screen.getByText(
        /cycles are created automatically for this UGC deal; manual cycles are for one-off windows/i,
      ),
    ).toBeTruthy();
  });

  it('shows no helper line for a campaign without auto cycles', async () => {
    renderPage();
    const campaignSelect = await openNewCycleModal();
    await pickOption(campaignSelect, SUMMER);

    expect(
      screen.queryByText(/cycles are created automatically for this UGC deal/i),
    ).toBeNull();
  });

  it('hides the helper on a creator copy that inherits the frequency, but shows it on the program campaign', async () => {
    // Newest-first: the creator copy leads the list. Both rows display the
    // same cadence, but only the program campaign mints auto cycles.
    campaignList = [
      {
        id: 'camp-copy',
        name: 'Summer Campaign (Alice)',
        payCycleFrequency: 'MONTHLY',
        isProgramCampaign: false,
      },
      {
        id: 'camp-1',
        name: 'Summer Campaign',
        payCycleFrequency: 'MONTHLY',
        isProgramCampaign: true,
      },
    ];
    renderPage();
    const campaignSelect = await openNewCycleModal();

    await pickOption(campaignSelect, SUMMER_COPY);
    expect(
      screen.queryByText(/cycles are created automatically for this UGC deal/i),
    ).toBeNull();

    await pickOption(campaignSelect, SUMMER);
    expect(
      screen.getByText(/cycles are created automatically for this UGC deal/i),
    ).toBeTruthy();
  });

  it('saving a frequency change refetches campaigns so the helper shows in the same session', async () => {
    // Mount with auto cycles off everywhere.
    renderPage();
    const frequencySelect = await findFrequencySelect();
    await pickOption(frequencySelect, 'Monthly');

    // After the PATCH the server reports the new cadence; the page must
    // refetch the list (stale mount-time data hid the helper before).
    campaignList = [
      {
        id: 'camp-1',
        name: 'Summer Campaign',
        payCycleFrequency: 'MONTHLY',
        isProgramCampaign: true,
      },
    ];
    fireEvent.click(
      screen.getByRole('button', { name: /save payment settings/i }),
    );

    // savePaymentSettings fires this refetch without awaiting it (fire and
    // forget — see app/brand/payments/page.tsx). The call itself is
    // registered synchronously (the mock pushes onto fetchCalls before any
    // await), so this assertion resolves near-instantly regardless of load
    // and still fails fast if the refetch is genuinely never fired.
    await waitFor(() => {
      const listFetches = fetchCalls.filter(
        (c) => c.method === 'GET' && c.url.startsWith('/api/brand/campaigns'),
      );
      expect(listFetches.length).toBeGreaterThanOrEqual(2);
    });

    // The refetch above is only known to have been DISPATCHED, not resolved
    // and applied to state — fetchCampaigns's chain (fetch -> .json() ->
    // setCampaigns) is pure promise/microtask ordering with no real timer
    // anywhere in it. Rather than let the next findBy* race a real clock for
    // however many ticks that chain happens to need, drain it deterministically:
    // a single 0ms macrotask is guaranteed to run after every microtask queued
    // so far (Node/browsers always fully empty the microtask queue before
    // advancing to the next timer phase), so this has no timeout ceiling to
    // blow past under CPU contention — it simply waits for the real work to
    // finish, however long that takes in wall-clock terms.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // campaigns state is now guaranteed to reflect the refetched list, so
    // opening the modal and reading the helper text are synchronous from
    // here — no waitFor/findBy* needed for either.
    const buttons = screen.getAllByRole('button', { name: /new pay cycle/i });
    fireEvent.click(buttons[0]);
    const campaignSelect = within(screen.getByRole('dialog')).getByLabelText(
      'UGC Deal',
    );
    expect(selectedText(campaignSelect)).toBe('Select UGC deal...');

    await pickOption(campaignSelect, SUMMER);
    expect(
      screen.getByText(/cycles are created automatically for this UGC deal/i),
    ).toBeTruthy();
  });
});

describe('BrandPaymentsPage — Add Payment entry point', () => {
  it('the Payments tab header exposes Add Payment and opens the modal', async () => {
    renderPage();
    // The tab strip is production's hand-rolled <button> row — the epic's
    // ui/Tabs migration is not what shipped, so the accessible role here is
    // still `button`.
    // ⛳ role="tab", NOT role="button" (2026-09-06). The Pay Cycles / Payments
    // strip was two bare <button>s in a plain <div> — no `role="tablist"`, no
    // `role="tab"`, no `aria-selected` — so a screen reader could not navigate
    // it. That was a real accessibility defect, caught by four Playwright cases
    // failing on `getByRole("tab")`. The strip now uses the shared
    // `components/ui/Tabs` primitive, whose underline variant already renders
    // the same bottom rule and 2px active border the markup hand-rolled.
    //
    // Querying by the ROLE rather than the tag is the stronger assertion: it
    // fails if the strip ever regresses to bare buttons again.
    fireEvent.click(await screen.findByRole('tab', { name: 'Payments' }));

    const addButtons = await screen.findAllByRole('button', {
      name: /add payment/i,
    });
    fireEvent.click(addButtons[0]);

    // The modal is open: its dialog title and creator picker are rendered.
    expect(await screen.findByLabelText('Creator')).toBeTruthy();
    expect(screen.getByLabelText('Amount in dollars')).toBeTruthy();
  });
});
