// @vitest-environment jsdom
/**
 * KeepLiveForm — React Testing Library component test.
 *
 * Covers the email-confirmation form rendered on the public
 * `/portfolio/[id]/keep` relay page. Since 2026-08-20 this is a FREE grant
 * surface, not a checkout: the portfolio is included on every plan.
 *
 * The load-bearing assertion here is the negative one — NO price and NO payment
 * language reaches the creator, whatever plan they are on. The form takes no
 * plan input at all, so a single render covers FREE, PRO, MAX and logged-out.
 *
 * Coverage:
 *   - Renders email input + a call to action that says "Keep my portfolio",
 *     with no "$50", no "checkout", no "pay" anywhere in the rendered output.
 *   - Clicking submit with an empty `required` input does NOT POST (native
 *     HTML5 validation blocks the submit before our onSubmit handler runs).
 *   - A granted response shows the confirmation and follows the statusUrl.
 *   - A granted restore reports that the site is coming back online.
 *   - 401 (email mismatch) shows enumeration-safe generic copy.
 *   - 429 shows rate-limit copy.
 *   - 409 shows the server-provided message, and its fallback carries no price.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KeepLiveForm } from '@/components/portfolio/KeepLiveForm';

/** The primary call to action. Kept as a regex so a copy tweak does not break the suite. */
const SUBMIT = /keep my portfolio online/i;

/** Anything that would read to a creator as "this costs money". */
const PRICE_OR_PAYMENT = /\$|\bpay\b|\bpaid\b|\bpayment\b|\bcheckout\b|\bsubscription\b/i;

describe('<KeepLiveForm /> — render', () => {
  it('renders email input + a free "keep" call to action', () => {
    render(<KeepLiveForm portfolioId="abc123" />);
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /keep my portfolio/i }),
    ).toBeInTheDocument();
  });

  it('shows no price and no payment language to any creator', () => {
    const { container } = render(<KeepLiveForm portfolioId="abc123" />);
    expect(container.textContent ?? '').not.toMatch(PRICE_OR_PAYMENT);
    // Belt and braces: the old CTA is gone for good.
    expect(
      screen.queryByRole('button', { name: /continue to checkout/i }),
    ).toBeNull();
  });
});

describe('<KeepLiveForm /> — submit guards', () => {
  it('does not POST when the input is empty (HTML5 required attribute blocks the submit)', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const user = userEvent.setup();

    render(<KeepLiveForm portfolioId="abc123" />);

    await user.click(screen.getByRole('button', { name: /keep my portfolio/i }));

    // Give React a tick to flush any potential state update.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('<KeepLiveForm /> — successful submit', () => {
  let originalHref: string;

  beforeEach(() => {
    originalHref = window.location.href;
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { href: originalHref },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs to /api/portfolio/<id>/keep and follows the returned statusUrl', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        granted: true,
        restored: false,
        statusUrl: 'https://rippleugc.com/portfolio-maker/status?token=tok',
      }),
    } as Response);
    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<KeepLiveForm portfolioId="abc123" />);

    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(screen.getByRole('button', { name: /keep my portfolio/i }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/portfolio/abc123/keep');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      email: 'creator@example.com',
    });

    await waitFor(() => {
      expect(window.location.href).toBe(
        'https://rippleugc.com/portfolio-maker/status?token=tok',
      );
    });
    // Never Stripe.
    expect(window.location.href).not.toContain('checkout.stripe.com');
  });

  it('reports a restore when the portfolio had been taken down', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ granted: true, restored: true }),
      } as Response),
    );
    const user = userEvent.setup();
    render(<KeepLiveForm portfolioId="abc123" />);
    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(screen.getByRole('button', { name: /keep my portfolio/i }));

    await waitFor(() => {
      expect(screen.getByText(/putting it back online/i)).toBeInTheDocument();
    });

    // The old contract navigated to checkout.stripe.com here. Nothing may
    // navigate now — there is nowhere to go.
    expect(window.location.href).toBe(originalHref);

    // And the form is gone, so a second press cannot re-submit.
    expect(
      screen.queryByRole('button', { name: SUBMIT }),
    ).not.toBeInTheDocument();
  });
});

describe('<KeepLiveForm /> — non-success branches', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function submitWithStatus(
    status: number,
    body: Record<string, unknown> = {},
  ) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status, json: async () => body } as Response),
    );
    const user = userEvent.setup();
    const rendered = render(<KeepLiveForm portfolioId="abc123" />);
    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(screen.getByRole('button', { name: /keep my portfolio/i }));
    return rendered;
  }

  it('429 shows rate-limit copy', async () => {
    await submitWithStatus(429);
    await waitFor(() => {
      expect(screen.getByText(/too many attempts/i)).toBeInTheDocument();
    });
  });

  it('409 shows the server-provided error message', async () => {
    await submitWithStatus(409, {
      error: 'This portfolio is still generating.',
    });
    await waitFor(() => {
      expect(screen.getByText(/still generating/i)).toBeInTheDocument();
    });
  });

  it('409 falls back to price-free "already yours" copy', async () => {
    const { container } = await submitWithStatus(409);
    await waitFor(() => {
      expect(screen.getByText(/already yours to keep/i)).toBeInTheDocument();
    });
    expect(container.textContent ?? '').not.toMatch(PRICE_OR_PAYMENT);
  });

  it('401 shows the enumeration-safe generic copy', async () => {
    await submitWithStatus(401);
    await waitFor(() => {
      expect(screen.getByText(/couldn't verify that email/i)).toBeInTheDocument();
    });
  });

  it('a stale server response carrying a checkoutUrl is NOT followed', async () => {
    const originalHref = window.location.href;
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { href: originalHref },
    });
    await submitWithStatus(200, {
      checkoutUrl: 'https://checkout.stripe.com/c/xyz',
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.href).toBe(originalHref);
  });
});
