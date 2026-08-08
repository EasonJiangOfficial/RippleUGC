// @vitest-environment jsdom
/**
 * KeepLiveForm — React Testing Library component test.
 *
 * ⚠️ INVERTED 2026-08-08. This file used to describe the form as "the
 * mock-Stripe checkout surface", assert a "continue to checkout" button, and
 * assert that a successful submit sets `window.location.href` to a Stripe
 * `checkoutUrl`. The owner removed the charge ("For the free portfolio just
 * include that in the plans. It shouldn't cost anything. Remove the $50 or
 * payment thing."), so those assertions now pin a contract the product does not
 * have. They are replaced by their opposites: the button quotes no amount, a
 * success NEVER navigates anywhere, and no Stripe URL can appear.
 *
 * Coverage:
 *   - Renders email input + a price-free submit button.
 *   - Empty `required` input does NOT POST.
 *   - Successful submit shows the free-confirmation copy, navigates NOWHERE,
 *     and hides the form so it cannot be re-submitted.
 *   - 202 (still building) shows the reassuring "it's free" copy.
 *   - 401 (email mismatch) shows enumeration-safe generic copy.
 *   - 429 shows rate-limit copy.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KeepLiveForm } from '@/components/portfolio/KeepLiveForm';

/** The submit button, by its current price-free name. */
const SUBMIT = /keep my portfolio online/i;

describe('<KeepLiveForm /> — render', () => {
  it('renders email input + submit button', () => {
    render(<KeepLiveForm portfolioId="abc123" />);
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SUBMIT })).toBeInTheDocument();
  });

  it('the submit button asks for no money', () => {
    render(<KeepLiveForm portfolioId="abc123" />);
    const label = screen.getByRole('button', { name: SUBMIT }).textContent ?? '';
    expect(label).not.toMatch(/\$/);
    expect(label).not.toMatch(/checkout|pay\b/i);
  });
});

describe('<KeepLiveForm /> — submit guards', () => {
  it('does not POST when the input is empty (HTML5 required attribute blocks the submit)', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const user = userEvent.setup();

    render(<KeepLiveForm portfolioId="abc123" />);

    // Clicking submit with an empty `required` input fires the browser's
    // built-in validation and does NOT call our onSubmit handler. We
    // verify the network side-effect was skipped.
    await user.click(screen.getByRole('button', { name: SUBMIT }));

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
    // Allow our test to observe href reassignment.
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { href: originalHref },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('POSTs to /api/portfolio/<id>/keep and confirms in place — it never leaves for Stripe', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        free: true,
        kept: true,
        restored: false,
        message:
          'Your portfolio is included free and stays online permanently. Nothing to pay.',
      }),
    } as Response);
    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<KeepLiveForm portfolioId="abc123" />);

    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(screen.getByRole('button', { name: SUBMIT }));

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/portfolio/abc123/keep');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      email: 'creator@example.com',
    });

    await waitFor(() => {
      expect(screen.getByText(/included free/i)).toBeInTheDocument();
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
      vi.fn().mockResolvedValue({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      } as Response),
    );
    const user = userEvent.setup();
    render(<KeepLiveForm portfolioId="abc123" />);
    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(screen.getByRole('button', { name: SUBMIT }));
  }

  it('429 shows rate-limit copy', async () => {
    await submitWithStatus(429);
    await waitFor(() => {
      expect(screen.getByText(/too many attempts/i)).toBeInTheDocument();
    });
  });

  it('202 (still building) reassures instead of asking for money', async () => {
    // Replaces the old "409 falls back to 'already paid' copy" case: a
    // not-yet-built portfolio is no longer an error, and the copy must not
    // send the creator looking for a payment screen.
    await submitWithStatus(202, {
      free: true,
      kept: false,
      message:
        "Your portfolio is still building. It's included free — nothing to pay.",
    });
    await waitFor(() => {
      expect(screen.getByText(/still building/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/\$\s*\d/)).not.toBeInTheDocument();
  });

  it('401 shows the enumeration-safe generic copy', async () => {
    await submitWithStatus(401);
    await waitFor(() => {
      expect(
        screen.getByText(/couldn't verify that email/i),
      ).toBeInTheDocument();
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
