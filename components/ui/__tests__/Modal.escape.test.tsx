// @vitest-environment jsdom
/**
 * The shared Modal (18 users) closes on Escape unless a nested layer already
 * consumed that Escape. An open SelectField menu consumes it: that Escape
 * closes only the menu, and the next one closes the modal.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@/__tests__/helpers/select-field";
import { Modal } from "@/components/ui/Modal";
import { SelectField } from "@/components/ui/SelectField";

afterEach(cleanup);

describe("Modal Escape", () => {
  it("closes the modal when nothing consumes the Escape", () => {
    const onClose = vi.fn();
    render(
      <Modal isOpen onClose={onClose} title="Plain">
        <p>Body</p>
      </Modal>,
    );
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("an Escape inside an open select closes only the select", async () => {
    const onClose = vi.fn();
    render(
      <Modal isOpen onClose={onClose} title="With picker">
        <SelectField
          aria-label="Plan"
          value="a"
          onValueChange={() => {}}
          options={[
            { value: "a", label: "Alpha" },
            { value: "b", label: "Beta" },
          ]}
        />
      </Modal>,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Plan" }));
    const listbox = await screen.findByRole("listbox");
    fireEvent.keyDown(listbox, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Plan" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
