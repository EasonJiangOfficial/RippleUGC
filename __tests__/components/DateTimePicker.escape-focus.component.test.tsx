// @vitest-environment jsdom
/**
 * DateTimePicker — a hover-opened (unpinned) popover must not hijack Escape.
 *
 * Same root cause as StatusPicker's #1304 fix: `openOnHover` (5 call sites
 * inside this component; the live caller is PostPlannerTable's row picker)
 * turned `isOpen` from "the user chose this" into "a mouse stopped moving",
 * but the Escape handler was still gated on `isOpen` alone — no `pinnedRef`
 * check, even though the pin machinery already exists here (used by the
 * outside-click and hover-close paths).
 *
 * So a pointer resting on a date cell for 140ms opened the popover with no
 * user intent, and a subsequent Escape — aimed at whatever the user was
 * actually doing — (a) stole focus to the trigger, and (b) `stopPropagation`'d
 * before it could reach a `window`-level Escape consumer. Real victims exist
 * in this codebase: `AddToPlannerSlideout`, `VideoPreviewSlideout`,
 * `ReferenceVideoViewer`, and `InspirationPickerPanel` all close themselves
 * via `window.addEventListener("keydown", ...)` checking `e.key === "Escape"`
 * — each is reachable from the same planner surface that renders the
 * hover-opened DateTimePicker. `document` is encountered before `window` in
 * the bubble path, so `stopPropagation()` on the document listener stops the
 * event from ever reaching those window listeners.
 *
 * The fix mirrors StatusPicker: unpinned Escape closes the preview only (no
 * stopPropagation, no focus move); pinned (click or keyboard-open) keeps
 * today's behaviour (stopPropagation + focus returns to the trigger).
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DateTimePicker } from '@/components/ui/DateTimePicker';
import { ThemeProvider } from '@/lib/theme-context';
import { ToastProvider } from '@/lib/toast-context';

function renderPicker(
  props: Partial<React.ComponentProps<typeof DateTimePicker>> = {},
  extra?: React.ReactNode,
) {
  return render(
    <ThemeProvider>
      <ToastProvider>
        <div>
          {extra}
          <DateTimePicker value="2026-06-08T14:30" onChange={() => {}} {...props} />
        </div>
      </ToastProvider>
    </ThemeProvider>,
  );
}

describe('<DateTimePicker /> — a hover-opened (unpinned) popover must not hijack Escape', () => {
  it('hover-open, focus elsewhere, Escape closes the popover WITHOUT moving focus to the trigger', async () => {
    const user = userEvent.setup();
    renderPicker({ openOnHover: true }, <input data-testid="elsewhere" />);

    await user.hover(screen.getByRole('button'));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

    const elsewhere = screen.getByTestId('elsewhere');
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // Focus must stay exactly where it was — not on the trigger.
    expect(document.activeElement).toBe(elsewhere);
  });

  it('hover-open, Escape does NOT stopPropagation — a window-level Escape consumer (e.g. AddToPlannerSlideout) still sees it', async () => {
    const user = userEvent.setup();
    const outerHandler = vi.fn();
    window.addEventListener('keydown', outerHandler);
    try {
      renderPicker({ openOnHover: true });

      await user.hover(screen.getByRole('button'));
      await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(outerHandler).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', outerHandler);
    }
  });

  it('no regression, click to open (pinned): Escape closes the popover and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderPicker();

    const trigger = screen.getByRole('button');
    await user.click(trigger);
    await screen.findByRole('dialog');

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('no regression, keyboard-open (Enter on the focused trigger): Escape returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderPicker();

    const trigger = screen.getByRole('button');
    trigger.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});
