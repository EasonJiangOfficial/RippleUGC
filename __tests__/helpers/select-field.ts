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
 */
import { fireEvent, screen } from "@testing-library/react";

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
