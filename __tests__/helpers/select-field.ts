/**
 * Drive `components/ui/SelectField.tsx` (or any shadcn/Radix Select) in jsdom.
 *
 * The trigger is a button with role="combobox"; options only mount after it
 * opens, so `fireEvent.change`, `userEvent.selectOptions`, `.value` and
 * `HTMLSelectElement` casts no longer work. Open, then click:
 *
 *   await pickOption(screen.getByLabelText("Plan"), "Pro");
 *   expect(selectedText(screen.getByLabelText("Plan"))).toBe("Pro");
 *
 * A plain click opens it: Radix opens mouse users on pointerdown and every
 * other pointer type on click, and jsdom's click carries no pointer type.
 *
 * Importing this module installs the jsdom shims Radix needs
 * (hasPointerCapture, releasePointerCapture, scrollIntoView), so a test may
 * also open the trigger with `userEvent.click` without an unhandled TypeError.
 *
 * While the menu is open, Radix marks the rest of the page aria-hidden, so
 * `getByRole("combobox")` stops resolving. After `openOptions`, call
 * `closeOptions()` before querying the trigger again.
 */
import { fireEvent, screen } from "@testing-library/react";

if (typeof Element !== "undefined") {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}

type Name = string | RegExp;

/** Open the select, then click the option with this accessible name. */
export async function pickOption(trigger: HTMLElement, name: Name): Promise<void> {
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("option", { name }));
}

/** Open the select and return its options (replaces `select.options`). */
export function openOptions(trigger: HTMLElement): HTMLElement[] {
  fireEvent.click(trigger);
  return screen.getAllByRole("option");
}

/** The text the closed trigger shows: the selected label, or the placeholder. */
export function selectedText(trigger: HTMLElement): string {
  return (trigger.textContent ?? "").trim();
}

/** Close an open menu (Escape), so the rest of the page is queryable again. */
export function closeOptions(): void {
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
}
