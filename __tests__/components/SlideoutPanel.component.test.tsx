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

  it('does NOT render the header heading when title prop is omitted', () => {
    render(
      <SlideoutPanel open={true} onClose={() => {}}>
        <div>x</div>
      </SlideoutPanel>,
    );

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });
});

describe('<SlideoutPanel /> — close paths', () => {
  it('clicking the backdrop fires onClose', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <SlideoutPanel open={true} onClose={onClose} title="X">
        <div>body</div>
      </SlideoutPanel>,
    );

    // The backdrop is the first portaled div with bg-black/40.
    const backdrop = document.querySelector('.bg-black\\/40');
    expect(backdrop).not.toBeNull();
    await user.click(backdrop as Element);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clicking the × button fires onClose', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <SlideoutPanel open={true} onClose={onClose} title="X">
        <div>body</div>
      </SlideoutPanel>,
    );

    // The × button is the only button in the panel when no children render one.
    const buttons = screen.getAllByRole('button');
    // First button is the × close (header has only the close button).
    await user.click(buttons[0]);

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
