// @vitest-environment jsdom
/**
 * Brand Payments page — viewBonusMode default safety (hardening regression).
 *
 * Bug (HIGH): the page seeded `viewBonusMode` state with "ADD" and used "ADD"
 * as the fetch fallback, while the schema/live DB default is "REPLACE". On a
 * failed GET /api/brand/campaign the editable settings form still renders
 * (it is gated only on `!settingsLoading`, which flips false in the `finally`
 * even on error). Saving any unrelated field then PATCHes
 * `viewBonusMode: "ADD"`, which the route persists + propagates to every
 * creator copy — silently flipping REPLACE->ADD and inflating creator pay.
 *
 * These tests pin the corrected default to REPLACE for the two REPRO paths:
 *   1. settings fetch FAILS  -> form renders with REPLACE selected (not ADD).
 *   2. settings fetch OK but omits viewBonusMode -> fallback is REPLACE.
 *
 * The View Bonus Mode radios only render once the "View bonuses" lane is
 * selected, so each test opens that lane first. Since the pay-structure
 * unification the page renders the shared PayStructureForm, which SEEDS that
 * lane ON when nothing else is configured (the older exclusivity UI seeded it
 * off and always needed a click) — so the helper toggles only when the lane is
 * off. The pinned property is unchanged: the UNDERLYING viewBonusMode state
 * must seed as REPLACE (the save body always sends it, whatever lane is
 * chosen), and all three assertions below are byte-identical to before.
 *
 * They are deterministic: all network access is stubbed, no DB/Redis.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { ToastProvider } from '@/lib/toast-context';
import BrandPaymentsPage from '@/app/brand/payments/page';

// framer-motion's animation runtime is noisy/non-deterministic under jsdom;
// reduce it to plain DOM elements so the radios render synchronously.
vi.mock('framer-motion', () => {
  const passthrough = (tag: string) =>
    function Motion({ children, ...props }: Record<string, unknown>) {
      // Strip framer-only props that React would warn about on a DOM node.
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
      return require('react').createElement(tag, rest, children as never);
    };
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
    motion: new Proxy(
      {},
      { get: (_target, key: string) => passthrough(String(key)) },
    ),
  };
});

function renderPage() {
  return render(
    <ToastProvider>
      <BrandPaymentsPage />
    </ToastProvider>,
  );
}

/**
 * The View Bonus Mode radios are hidden until the "View bonuses" lane is
 * selected. Wait for the settings form, ensure the lane is ON (the shared
 * PayStructureForm may already have seeded it that way — clicking then would
 * turn it OFF and hide the radios), and return the two radios.
 */
async function openViewBonusLane() {
  const laneButton = await screen.findByRole('button', {
    name: /^view bonuses$/i,
  });
  if (laneButton.getAttribute('aria-pressed') !== 'true') {
    fireEvent.click(laneButton);
  }
  const replaceRadio = (await screen.findByRole('radio', {
    name: /replace base pay/i,
  })) as HTMLInputElement;
  const addRadio = screen.getByRole('radio', {
    name: /add onto base pay/i,
  }) as HTMLInputElement;
  return { replaceRadio, addRadio };
}

/**
 * Build a fetch stub. `campaignSettings` controls the GET /api/brand/campaign
 * response; every other endpoint resolves to a harmless empty payload so the
 * page mounts without throwing.
 */
function stubFetch(campaignSettings: { ok: boolean; body?: unknown }) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const json = (body: unknown) =>
      ({ ok: true, json: async () => body }) as unknown as Response;

    // Order matters: the plural "/api/brand/campaigns" list endpoint must be
    // matched BEFORE the singular "/api/brand/campaign" settings endpoint,
    // since the latter is a string prefix of the former.
    if (url.startsWith('/api/brand/campaigns')) {
      return json([]);
    }
    if (url.startsWith('/api/brand/campaign')) {
      if (!campaignSettings.ok) {
        return { ok: false, status: 500, json: async () => ({}) } as Response;
      }
      return json(campaignSettings.body ?? {});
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

describe('BrandPaymentsPage — viewBonusMode default', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', stubFetch({ ok: true, body: {} }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('defaults the View Bonus Mode radio to REPLACE when the settings fetch FAILS', async () => {
    vi.stubGlobal('fetch', stubFetch({ ok: false }));
    renderPage();

    // The settings form renders even after a failed load (gated on
    // !settingsLoading). Select the lane to reveal the View Bonus Mode
    // control.
    const { replaceRadio, addRadio } = await openViewBonusLane();

    // REPLACE must be selected — never ADD — on a failed load, otherwise a
    // subsequent save would inflate creator pay.
    expect(replaceRadio.checked).toBe(true);
    expect(addRadio.checked).toBe(false);
  });

  it('falls back to REPLACE when the settings response omits viewBonusMode', async () => {
    // 200 OK but the payload has no viewBonusMode field (matches a fresh
    // campaign whose DB row took the REPLACE schema default).
    vi.stubGlobal(
      'fetch',
      stubFetch({ ok: true, body: { paymentPerVideo: 1, viewBonuses: [] } }),
    );
    renderPage();

    const { replaceRadio, addRadio } = await openViewBonusLane();

    expect(replaceRadio.checked).toBe(true);
    expect(addRadio.checked).toBe(false);
  });

  it('honors an explicit ADD value returned by the settings response', async () => {
    // Sanity check that the fallback does not clobber a real ADD setting.
    vi.stubGlobal(
      'fetch',
      stubFetch({ ok: true, body: { viewBonusMode: 'ADD', viewBonuses: [] } }),
    );
    renderPage();

    const { replaceRadio, addRadio } = await openViewBonusLane();
    await waitFor(() => expect(addRadio.checked).toBe(true));
    expect(replaceRadio.checked).toBe(false);
  });
});
