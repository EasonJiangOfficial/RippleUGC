// @vitest-environment jsdom
/**
 * KeepLiveForm — React Testing Library component test.
 *
 * Covers the email-confirmation form rendered on the public
 * `/portfolio/[id]/keep` relay page. This is the mock-Stripe checkout
 * surface — the form POSTs to /api/portfolio/[id]/keep and follows the
 * returned checkoutUrl.
 *
 * Coverage:
 *   - Renders email input + submit button.
 *   - Clicking submit with an empty `required` input does NOT POST
 *     (native HTML5 validation blocks the submit BEFORE our onSubmit
 *     handler runs). Note: this asserts the network-level no-op only.
 *     The component's JS-side empty-trimmed-string guard (which fires
 *     "Please enter your email" on whitespace-only input) is exercised
 *     indirectly via the type-then-submit flows below — a focused unit
 *     test of that branch would require bypassing the `required` attr,
 *     which is out of scope for this RTL surface.
 *   - Successful submit triggers window.location.href = checkoutUrl.
 *   - 401 (email mismatch) shows enumeration-safe generic copy.
 *   - 429 shows rate-limit copy.
 *   - 409 (already paid) shows server-provided message.
 *   - 503 shows availability copy.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KeepLiveForm } from '@/components/portfolio/KeepLiveForm';

describe('<KeepLiveForm /> — render', () => {
  it('renders email input + submit button', () => {
    render(<KeepLiveForm portfolioId="abc123" />);
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /continue to checkout/i }),
    ).toBeInTheDocument();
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
    await user.click(
      screen.getByRole('button', { name: /continue to checkout/i }),
    );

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

  it('POSTs to /api/portfolio/<id>/keep and redirects to the checkoutUrl', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ checkoutUrl: 'https://checkout.stripe.com/c/xyz' }),
    } as Response);
    vi.stubGlobal('fetch', fetchSpy);

    const user = userEvent.setup();
    render(<KeepLiveForm portfolioId="abc123" />);

    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(
      screen.getByRole('button', { name: /continue to checkout/i }),
    );

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/portfolio/abc123/keep');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ email: 'creator@example.com' });

    await waitFor(() => {
      expect(window.location.href).toBe('https://checkout.stripe.com/c/xyz');
    });
  });
});

describe('<KeepLiveForm /> — error branches', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function submitWithStatus(status: number, body: Record<string, unknown> = {}) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => body,
      } as Response),
    );
    const user = userEvent.setup();
    render(<KeepLiveForm portfolioId="abc123" />);
    await user.type(screen.getByLabelText(/email/i), 'creator@example.com');
    await user.click(
      screen.getByRole('button', { name: /continue to checkout/i }),
    );
  }

  it('429 shows rate-limit copy', async () => {
    await submitWithStatus(429);
    await waitFor(() => {
      expect(screen.getByText(/too many attempts/i)).toBeInTheDocument();
    });
  });

  it('409 shows the server-provided error message', async () => {
    await submitWithStatus(409, { error: 'This portfolio is still generating.' });
    await waitFor(() => {
      expect(screen.getByText(/still generating/i)).toBeInTheDocument();
    });
  });

  it('409 falls back to "already paid" copy when no error string is provided', async () => {
    await submitWithStatus(409);
    await waitFor(() => {
      expect(screen.getByText(/already paid/i)).toBeInTheDocument();
    });
  });

  it('503 shows "checkout temporarily unavailable" copy', async () => {
    await submitWithStatus(503);
    await waitFor(() => {
      expect(screen.getByText(/temporarily unavailable/i)).toBeInTheDocument();
    });
  });

  it('401 shows the enumeration-safe generic copy', async () => {
    await submitWithStatus(401);
    await waitFor(() => {
      expect(
        screen.getByText(/couldn't verify that email/i),
      ).toBeInTheDocument();
    });
  });
});
