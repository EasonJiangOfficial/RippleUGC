// @vitest-environment jsdom
/**
 * Brand Payments page — "New Pay Cycle" modal with a Custom cadence.
 *
 * Smoke tests for the custom start/end date feature:
 *   1. The cadence picker offers Custom alongside the presets.
 *   2. Selecting Custom never prefills the end date (the brand picks both
 *      dates explicitly) and shows the one-off helper copy.
 *   3. Preset cadences PREFILL the end date from the start date (weekly +7d,
 *      monthly +1 month with end-of-month clamping) while staying editable.
 *   4. Client-side validation blocks a Custom window longer than 92 days
 *      before any network call.
 *
 *
 * The pickers are the app's standard dropdown (components/ui/SelectField,
 * owner 2026-10-29: "the ui need to match"), not native <select>s, so the
 * tests open the trigger and click the option instead of fireEvent.change.
 *
 * Deterministic: all network access is stubbed, no DB/Redis.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import {
  closeOptions,
  openOptions,
  pickOption,
  selectedText,
} from '@/__tests__/helpers/select-field';
import { ToastProvider } from '@/lib/toast-context';
import { ToastWrapper } from '@/components/ui/ToastWrapper';
import BrandPaymentsPage from '@/app/brand/payments/page';

vi.mock("@/components/ui/DateField", async () =>
  await import("@/__tests__/helpers/date-field-mock"),
);

// framer-motion's animation runtime is noisy/non-deterministic under jsdom;
// reduce it to plain DOM elements. The passthrough components are CACHED per
// tag — a fresh component identity per render would remount the subtree and
// wipe controlled input state between renders.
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

/**
 * Fetch stub: every endpoint the page touches resolves to a harmless empty
 * payload; /api/brand/campaigns returns one campaign so the create form can
 * be filled. All calls are recorded so tests can assert what was (not) sent.
 */
function stubFetch(calls: Array<{ url: string; method: string }>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, method: init?.method ?? 'GET' });
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;

    // Plural list endpoint must match BEFORE the singular settings endpoint.
    if (url.startsWith('/api/brand/campaigns')) {
      return json([{ id: 'camp-1', name: 'Summer Campaign' }]);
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
    if (url.startsWith('/api/brand/pay-cycles')) {
      return json([]);
    }
    return json({});
  });
}

let fetchCalls: Array<{ url: string; method: string }>;

function renderPage() {
  return render(
    <ToastProvider>
      {/* ToastWrapper renders the toast messages into the DOM so the
          validation tests can assert on the error copy. */}
      <ToastWrapper />
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

/** Open the New Pay Cycle modal via the header button. */
async function openCreateModal() {
  const buttons = await screen.findAllByRole('button', {
    name: /new pay cycle/i,
  });
  fireEvent.click(buttons[0]);
  // The modal's own Frequency dropdown (the settings card has one too).
  const dialog = await screen.findByRole('dialog');
  const frequencySelect = within(dialog).getByLabelText('Frequency');
  expect(selectedText(frequencySelect)).toBe('Monthly');
  // The two day fields are <DateField> (the shared calendar popover), stood in
  // for by the test double — a native `input[type="date"]` here would mean the
  // page had regressed to the OS picker.
  expect(document.querySelector('input[type="date"]')).toBeNull();
  const dateInputs = Array.from(
    document.querySelectorAll('[data-testid="date-field"]'),
  ) as HTMLInputElement[];
  expect(dateInputs).toHaveLength(2);
  return { frequencySelect, startInput: dateInputs[0], endInput: dateInputs[1] };
}

describe('BrandPaymentsPage — custom pay cycle dates', () => {
  beforeEach(() => {
    fetchCalls = [];
    vi.stubGlobal('fetch', stubFetch(fetchCalls));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('offers a Custom cadence in the New Pay Cycle modal', async () => {
    renderPage();
    const { frequencySelect } = await openCreateModal();

    const labels = openOptions(frequencySelect).map((o) => o.textContent?.trim());
    expect(labels).toEqual(['Weekly', 'Bi-weekly', 'Monthly', 'Custom']);
    closeOptions();
  });

  it('Custom shows explicit date inputs with no prefill and the one-off helper copy', async () => {
    renderPage();
    const { frequencySelect, startInput, endInput } = await openCreateModal();

    await pickOption(frequencySelect, 'Custom');
    fireEvent.change(startInput, { target: { value: '2026-07-03' } });

    // No cadence-derived prefill for Custom — the brand picks the end date.
    expect(endInput.value).toBe('');

    // One-off recurrence is documented in-product.
    expect(
      screen.getByText(/runs once and does not repeat/i),
    ).toBeTruthy();

    // Both inputs stay editable.
    fireEvent.change(endInput, { target: { value: '2026-08-05' } });
    expect(endInput.value).toBe('2026-08-05');
    expect(startInput.value).toBe('2026-07-03');
  });

  it('presets prefill the end date from the start date and stay editable', async () => {
    renderPage();
    const { frequencySelect, startInput, endInput } = await openCreateModal();

    // Default cadence is MONTHLY — end-of-month clamping applies.
    fireEvent.change(startInput, { target: { value: '2026-01-31' } });
    expect(endInput.value).toBe('2026-02-28');

    // Switching cadence re-derives the prefill from the same start date.
    await pickOption(frequencySelect, 'Weekly');
    expect(endInput.value).toBe('2026-02-07');

    // The prefill is only a default — the brand can still override it.
    fireEvent.change(endInput, { target: { value: '2026-02-10' } });
    expect(endInput.value).toBe('2026-02-10');
  });

  it('blocks a Custom window longer than 92 days before any network call', async () => {
    renderPage();
    const { frequencySelect, startInput, endInput } = await openCreateModal();

    await pickOption(
      within(screen.getByRole('dialog')).getByLabelText('UGC Deal'),
      /Summer Campaign$/,
    );

    await pickOption(frequencySelect, 'Custom');
    fireEvent.change(startInput, { target: { value: '2026-01-01' } });
    fireEvent.change(endInput, { target: { value: '2026-06-01' } });

    fireEvent.click(screen.getByRole('button', { name: /create pay cycle/i }));

    expect(await screen.findByText(/at most 92 days/i)).toBeTruthy();
    const posts = fetchCalls.filter(
      (c) => c.method === 'POST' && c.url.startsWith('/api/brand/pay-cycles'),
    );
    expect(posts).toHaveLength(0);
  });

  it('blocks an end date on or before the start date before any network call', async () => {
    renderPage();
    const { frequencySelect, startInput, endInput } = await openCreateModal();

    await pickOption(
      within(screen.getByRole('dialog')).getByLabelText('UGC Deal'),
      /Summer Campaign$/,
    );

    await pickOption(frequencySelect, 'Custom');
    fireEvent.change(startInput, { target: { value: '2026-07-20' } });
    fireEvent.change(endInput, { target: { value: '2026-07-01' } });

    fireEvent.click(screen.getByRole('button', { name: /create pay cycle/i }));

    expect(
      await screen.findByText(/end date must be after the start date/i),
    ).toBeTruthy();
    const posts = fetchCalls.filter(
      (c) => c.method === 'POST' && c.url.startsWith('/api/brand/pay-cycles'),
    );
    expect(posts).toHaveLength(0);
  });
  it("switching from a preset to Custom clears the prefilled end date", async () => {
    // Regression: the preset-derived end date must not survive into Custom,
    // which is documented as never prefilling.
    renderPage();
    const { frequencySelect, startInput, endInput } = await openCreateModal();
    await pickOption(frequencySelect, 'Weekly');
    fireEvent.change(startInput, { target: { value: '2026-06-15' } });
    expect(endInput.value).toBe('2026-06-22'); // weekly prefill (+7d)
    await pickOption(frequencySelect, 'Custom');
    expect(endInput.value).toBe('');
  });
});
