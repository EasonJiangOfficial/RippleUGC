// @vitest-environment jsdom
/**
 * SlideoutPanel — React Testing Library component test.
 *
 * The pure-logic tests in __tests__/components/SlideoutPanel.test.ts cover
 * the prop contract via source inspection. This file covers actual render
 * behaviour: open/closed visibility, backdrop click, X click, title prop.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SlideoutPanel } from '@/components/ui/SlideoutPanel';

describe('<SlideoutPanel /> — visibility', () => {
  it('renders nothing visible when open=false', () => {
    render(
      <SlideoutPanel open={false} onClose={() => {}} title="Hidden">
        <div data-testid="body">inner</div>
      </SlideoutPanel>,
    );

    expect(screen.queryByTestId('body')).not.toBeInTheDocument();
    expect(screen.queryByText('Hidden')).not.toBeInTheDocument();
  });

  it('renders children + title when open=true', () => {
    render(
      <SlideoutPanel open={true} onClose={() => {}} title="My Panel">
        <div data-testid="body">inner</div>
      </SlideoutPanel>,
    );

    expect(screen.getByTestId('body')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'My Panel' })).toBeInTheDocument();
  });

  it('does NOT render the header heading when title is an empty string', () => {
    // `title` is required (not optional) on SlideoutPanelProps — see the
    // prop's doc comment in components/ui/SlideoutPanel.tsx for why an
    // optional title on a shared, five-consumer API was a foot-gun. The
    // component's `{title && <h2>…</h2>}` conditional still exists though,
    // so an empty string is the type-safe way to exercise this same "no
    // heading" runtime path that "title omitted" used to cover.
    render(
      <SlideoutPanel open={true} onClose={() => {}} title="">
        <div>x</div>
      </SlideoutPanel>,
    );

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});

describe('<SlideoutPanel /> — close paths', () => {
  it('clicking the backdrop fires onClose', async () => {
    const onClose = vi.fn();
    render(
      <SlideoutPanel open={true} onClose={onClose} title="X">
        <div data-testid="body">body</div>
      </SlideoutPanel>,
    );

    // The backdrop is the only fixed-position sibling of the panel that
    // doesn't contain the title or the body content — so we identify it
    // structurally rather than by Tailwind class (which would brake on a
    // theme refactor). The panel and the body are reachable via role +
    // testid; the backdrop is the remaining `fixed.inset-0` element.
    const body = screen.getByTestId('body');
    const allFixed = Array.from(document.querySelectorAll('[class*="fixed"]'));
    const backdrop = allFixed.find(
      (el) => !el.contains(body) && el !== body,
    );
    expect(backdrop, 'backdrop element not found').toBeDefined();

    // fireEvent (not userEvent) — the backdrop intentionally has no
    // pointer-events handler beyond onClick, so the synthetic click is
    // the semantic equivalent of what userEvent would dispatch.
    backdrop!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clicking the × button (only button in the header when no children render one) fires onClose', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <SlideoutPanel open={true} onClose={onClose} title="X">
        {/* No children buttons — ensures the only button in the doc is the × close. */}
        <div>body</div>
      </SlideoutPanel>,
    );

    // Single button assertion makes the test self-validating: if the
    // SlideoutPanel ever sprouts another header button (e.g. a help
    // affordance), this assertion forces the test to be updated rather
    // than silently clicking the wrong control.
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]);

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
