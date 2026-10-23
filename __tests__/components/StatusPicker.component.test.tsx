// @vitest-environment jsdom
/**
 * StatusPicker — React Testing Library component test.
 *
 * Covers visible-from-the-DOM behaviour:
 *   1. Closed state shows only the trigger; menu is NOT in the DOM.
 *   2. Click opens the menu (portaled to document.body).
 *   3. Menu shows all phases with the current one disabled.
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
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  it('shows the menu (portaled) with all phases on click', async () => {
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

  // Owner, 2026-10-13: *"I should be able to drag whatever I want to editing,
  // it's just a stage"*. Editing is an ordinary, clickable option.
  it('Editing is an enabled option: clicking it fires onSelect("EDITING")', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="FILMING" onSelect={onSelect}>
        <span>Filming</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');
    const editingItem = screen.getByRole('menuitem', { name: /Editing/i });
    expect(editingItem).not.toHaveAttribute('disabled');
    await user.click(editingItem);

    expect(onSelect).toHaveBeenCalledWith('EDITING');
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

describe('<StatusPicker /> — a hover-opened (unpinned) menu must not hijack keystrokes', () => {
  // #1301 added hover-to-open, but the document-level ArrowDown/Enter
  // listener was already gated only on `isOpen` — so a pointer resting over
  // the pill for 140ms opens the menu with no user intent, and any
  // ArrowDown+Enter typed anywhere on the page (e.g. in an unrelated text
  // field) silently commits a phase change. Only a PINNED (deliberately
  // opened) menu may act on Arrow/Enter.

  it('hovering open (unpinned) then ArrowDown+Enter on document does NOT call onSelect', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={onSelect}>
        <span>Not started</span>
      </StatusPicker>,
    );

    // Real mouse hover — matches the trigger's pointerType==='mouse' gate.
    await user.hover(screen.getByRole('button'));

    // Past the 140ms hover-open delay, opened WITHOUT a click/Enter — unpinned.
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());

    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onSelect).not.toHaveBeenCalled();
  });

  it('does not preventDefault on ArrowDown/ArrowUp while unpinned — must not eat keystrokes elsewhere on the page', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={() => {}}>
        <span>Not started</span>
      </StatusPicker>,
    );

    await user.hover(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());

    // `dispatchEvent` (what `fireEvent` returns) is `false` ONLY when a
    // handler called preventDefault() on a cancelable event — `true` here
    // proves the unpinned listener let the keystroke through untouched.
    expect(fireEvent.keyDown(document, { key: 'ArrowDown' })).toBe(true);
    expect(fireEvent.keyDown(document, { key: 'ArrowUp' })).toBe(true);
  });

  it('no regression: CLICKING the trigger pins the menu — ArrowDown+Enter DOES select', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={onSelect}>
        <span>Not started</span>
      </StatusPicker>,
    );

    await user.click(screen.getByRole('button'));
    await screen.findByRole('menu');

    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('FILMING');
  });

  it('keyboard-only: Enter on the focused trigger also pins — ArrowDown+Enter DOES select', async () => {
    // The trigger is a real <button>, so Enter/Space fires a native `click`
    // even though React's onKeyDown only stops propagation — that native
    // click reaches `handleTriggerClick`, which sets `pinnedRef.current =
    // true`. A keyboard user must not lose arrow navigation to this fix.
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={onSelect}>
        <span>Not started</span>
      </StatusPicker>,
    );

    const trigger = screen.getByRole('button');
    trigger.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');

    fireEvent.keyDown(document, { key: 'ArrowDown' });
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('FILMING');
  });
});

describe('<StatusPicker /> — a hover-opened (unpinned) menu must not hijack Escape', () => {
  // #1302 gated Arrow/Enter on `pinnedRef`, but left the Escape branch ABOVE
  // that guard — it ran unconditionally whenever `isOpen`, including a menu
  // opened merely by a pointer resting on the trigger for 140ms. Two
  // consequences: (1) it steals focus from whatever the user was actually
  // interacting with, and (2) its unconditional `preventDefault()` marks the
  // event handled, so an outer Escape consumer (a modal, a slideout) never
  // sees it. Neither should happen for a menu the user never asked to open.

  it('hover-open, focus elsewhere, Escape closes the menu WITHOUT moving focus to the trigger', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <input data-testid="elsewhere" />
        <StatusPicker current="NOT_STARTED" onSelect={() => {}}>
          <span>Not started</span>
        </StatusPicker>
      </div>,
    );

    await user.hover(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());

    const elsewhere = screen.getByTestId('elsewhere');
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    // Focus must stay exactly where it was — not on the trigger.
    expect(document.activeElement).toBe(elsewhere);
  });

  it('hover-open, Escape does NOT preventDefault — an outer Escape consumer still sees the key', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={() => {}}>
        <span>Not started</span>
      </StatusPicker>,
    );

    await user.hover(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('menu')).toBeInTheDocument());

    // `dispatchEvent`'s return is `false` only when a handler called
    // preventDefault() on a cancelable event — `true` proves it stayed live.
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true);
  });

  it('no regression, pinned (click to open): Escape closes the menu, returns focus to the trigger, and preventDefaults', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={() => {}}>
        <span>Not started</span>
      </StatusPicker>,
    );

    const trigger = screen.getByRole('button');
    await user.click(trigger);
    await screen.findByRole('menu');

    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('no regression, keyboard-pinned (Enter on the focused trigger): Escape returns focus to the trigger', async () => {
    const user = userEvent.setup();
    render(
      <StatusPicker current="NOT_STARTED" onSelect={() => {}}>
        <span>Not started</span>
      </StatusPicker>,
    );

    const trigger = screen.getByRole('button');
    trigger.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});
