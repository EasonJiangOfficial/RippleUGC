// @vitest-environment jsdom
/**
 * StatusPicker — React Testing Library component test.
 *
 * Covers visible-from-the-DOM behaviour:
 *   1. Closed state shows only the trigger; menu is NOT in the DOM.
 *   2. Click opens the menu (portaled to document.body).
 *   3. Menu shows all 5 phases with the current one disabled.
 *   4. Clicking an enabled option fires onSelect with that phase + closes.
 *   5. Clicking the disabled (current) option is a no-op.
 *   6. Escape closes the menu.
 *   7. ArrowDown then Enter selects the first non-current phase.
 *
 * The picker's option-list builder is covered by the pure-helper tests in
 * lib/planner/__tests__/creative-phase-picker.test.ts. This file covers
 * the wiring (click, keyboard, portal, focus) that those pure tests can't
 * see.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusPicker } from '@/components/posts/StatusPicker';

describe('<StatusPicker /> — closed state', () => {
  it('renders only the trigger child; menu is not in the DOM', () => {
    render(
      <StatusPicker current="FILMING" onSelect={() => {}}>
        <span data-testid="trigger-label">Filming</span>
      </StatusPicker>,
    );

    expect(screen.getByTestId('trigger-label')).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('respects the `disabled` prop — clicking the trigger does not open the menu', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="FILMING" onSelect={() => {}} disabled>
        <span>Filming</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('<StatusPicker /> — open state', () => {
  it('shows the menu (portaled) with all 5 phases on click', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="FILMING" onSelect={() => {}}>
        <span>Filming</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));

    const menu = await screen.findByRole('menu');
    expect(menu).toBeInTheDocument();

    // All five phases must be present. The picker has NO transition matrix.
    for (const label of ['Not started', 'Filming', 'Editing', 'Feedback', 'Posted']) {
      // Each option button is a menuitem with the phase label visible inside.
      const items = screen.getAllByText(label);
      expect(items.length).toBeGreaterThan(0);
    }
  });

  it('disables the CURRENT phase option (aria-disabled=true)', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="EDITING" onSelect={() => {}}>
        <span>Editing</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');

    // Among menuitems, exactly one is disabled — the current phase.
    const items = screen.getAllByRole('menuitem');
    const disabled = items.filter((el) => el.hasAttribute('disabled'));
    expect(disabled).toHaveLength(1);
    // Assert via visible label (semantic) rather than the internal DOM id.
    expect(disabled[0]).toHaveTextContent('Editing');
  });

  it('clicking an enabled option fires onSelect(phase) and closes the menu', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={onSelect}>
        <span>Not started</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');

    // Use the visible label rather than the internal DOM id — survives
    // any future refactor of the picker's id-generation scheme.
    const filmingItem = screen.getByRole('menuitem', { name: /Filming/i });
    await user.click(filmingItem);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('FILMING');

    // Menu is gone.
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('clicking the disabled current option is a no-op (onSelect not fired)', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="FILMING" onSelect={onSelect}>
        <span>Filming</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');

    const currentItem = screen.getByRole('menuitem', { name: /Filming/i });
    // The disabled attribute prevents the click handler from firing.
    await user.click(currentItem);

    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('<StatusPicker /> — keyboard control', () => {
  it('Escape closes the open menu', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="FILMING" onSelect={() => {}}>
        <span>Filming</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('ArrowDown then Enter selects the first enabled phase', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={onSelect}>
        <span>Not started</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');

    // First ArrowDown lands on the first enabled phase (FILMING — since
    // NOT_STARTED is current/disabled).
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('FILMING');
  });
});
