// @vitest-environment jsdom
/**
 * Pins every rule `components/ui/SelectField.tsx` promises its callers. Each
 * later select-sweep batch converts native <select>s onto this wrapper and
 * leans on these semantics, so they are proven here once.
 */
import * as React from "react";
import { describe, it, expect, vi, beforeAll } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";

import {
  SelectField,
  SELECT_FIELD_EMPTY,
  type SelectFieldProps,
} from "@/components/ui/SelectField";
import { openOptions, pickOption, selectedText } from "@/__tests__/helpers/select-field";

const DEALS = [
  { value: "", label: "No UGC deal" },
  { value: "d1", label: "Teamily" },
  { value: "d2", label: "Krea" },
];

function Controlled(props: Partial<SelectFieldProps> & { onSpy?: (v: string) => void; initial?: string }) {
  const { onSpy, initial = "", options = DEALS, ...rest } = props;
  const [v, setV] = React.useState(initial);
  return (
    <>
      <SelectField
        aria-label="Deal"
        value={v}
        options={options}
        {...rest}
        onValueChange={(next) => {
          onSpy?.(next);
          setV(next);
        }}
      />
      <output data-testid="state">{JSON.stringify(v)}</output>
    </>
  );
}

const trigger = () => screen.getByRole("combobox");

describe("SelectField: the empty-string sentinel", () => {
  it('shows the "" option as selected and round-trips "" without leaking the sentinel', async () => {
    const spy = vi.fn();
    render(<Controlled onSpy={spy} />);
    expect(selectedText(trigger())).toBe("No UGC deal");

    await pickOption(trigger(), "Teamily");
    expect(spy).toHaveBeenLastCalledWith("d1");
    expect(selectedText(trigger())).toBe("Teamily");

    await pickOption(trigger(), "No UGC deal");
    expect(spy).toHaveBeenLastCalledWith("");
    expect(screen.getByTestId("state").textContent).toBe('""');
    expect(selectedText(trigger())).toBe("No UGC deal");

    for (const [arg] of spy.mock.calls) expect(arg).not.toBe(SELECT_FIELD_EMPTY);
    expect(document.body.innerHTML).not.toContain(`value="${SELECT_FIELD_EMPTY}"`);
  });

  it('shows the placeholder for "" and undefined when no option has value ""', () => {
    const opts = DEALS.slice(1);
    const { rerender } = render(
      <SelectField aria-label="Deal" value="" onValueChange={() => {}} options={opts} placeholder="Choose a deal" />,
    );
    expect(selectedText(trigger())).toBe("Choose a deal");
    expect(trigger()).toHaveAttribute("data-placeholder");
    rerender(
      <SelectField aria-label="Deal" value={undefined} onValueChange={() => {}} options={opts} placeholder="Choose a deal" />,
    );
    expect(selectedText(trigger())).toBe("Choose a deal");
    rerender(<SelectField aria-label="Deal" value="d2" onValueChange={() => {}} options={opts} placeholder="Choose a deal" />);
    expect(selectedText(trigger())).toBe("Krea");
  });
});

describe("SelectField: action picker", () => {
  it('controlled value="" fires once per pick and snaps back to the placeholder', async () => {
    const onPick = vi.fn();
    render(
      <SelectField
        aria-label="Add step"
        value=""
        onValueChange={onPick}
        placeholder="Add a step…"
        options={[
          { value: "a", label: "Film hook" },
          { value: "b", label: "Edit" },
        ]}
      />,
    );
    await pickOption(trigger(), "Film hook");
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("a");
    expect(selectedText(trigger())).toBe("Add a step…");

    await pickOption(trigger(), "Film hook");
    expect(onPick).toHaveBeenCalledTimes(2);
    expect(selectedText(trigger())).toBe("Add a step…");
  });
});

describe("SelectField: name and FormData", () => {
  function FormHarness({ initial, options = DEALS }: { initial: string; options?: SelectFieldProps["options"] }) {
    return (
      <form data-testid="form">
        <Controlled initial={initial} name="campaignId" options={options} />
      </form>
    );
  }
  const formValues = () => new FormData(screen.getByTestId("form") as HTMLFormElement).getAll("campaignId");

  it('submits the real value through a hidden input, "" when empty, never the sentinel', async () => {
    render(<FormHarness initial="" />);
    expect(formValues()).toEqual([""]);

    await pickOption(trigger(), "Krea");
    expect(formValues()).toEqual(["d2"]);

    await pickOption(trigger(), "No UGC deal");
    expect(formValues()).toEqual([""]);

    const all = [...new FormData(screen.getByTestId("form") as HTMLFormElement).values()];
    expect(all).not.toContain(SELECT_FIELD_EMPTY);
  });

  it('submits "" for a placeholder-only select', () => {
    render(<FormHarness initial="" options={DEALS.slice(1)} />);
    expect(formValues()).toEqual([""]);
  });

  it("renders no hidden input without a name", () => {
    const { container } = render(<Controlled />);
    expect(container.querySelector('input[type="hidden"]')).toBeNull();
  });
});

describe("SelectField: groups and disabled options", () => {
  it("renders labelled groups and disables only the listed options", () => {
    render(
      <SelectField
        aria-label="Country"
        value=""
        onValueChange={() => {}}
        placeholder="Country"
        options={[
          { group: "Bank transfer", options: [{ value: "US", label: "United States" }] },
          {
            group: "PayPal only",
            options: [
              { value: "BR", label: "Brazil" },
              { value: "XX", label: "Unsupported", disabled: true, title: "Not supported yet" },
            ],
          },
        ]}
      />,
    );
    openOptions(trigger());
    const groups = screen.getAllByRole("group");
    expect(groups).toHaveLength(2);
    expect(within(groups[0]).getByText("Bank transfer")).toBeInTheDocument();
    expect(within(groups[1]).getByText("PayPal only")).toBeInTheDocument();
    expect(groups[1]).not.toHaveAttribute("aria-disabled");

    expect(screen.getByRole("option", { name: "United States" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("option", { name: "Brazil" })).not.toHaveAttribute("aria-disabled");
    const off = screen.getByRole("option", { name: "Unsupported" });
    expect(off).toHaveAttribute("aria-disabled", "true");
    expect(off).toHaveAttribute("title", "Not supported yet");
  });

  it("ignores a click on a disabled option", () => {
    const spy = vi.fn();
    render(
      <SelectField
        aria-label="Privacy"
        value=""
        onValueChange={spy}
        placeholder="Who can view"
        options={[
          { value: "PUBLIC", label: "Everyone" },
          { value: "SELF_ONLY", label: "Only me", disabled: true },
        ]}
      />,
    );
    openOptions(trigger());
    fireEvent.click(screen.getByRole("option", { name: "Only me" }));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("SelectField: trigger props", () => {
  it("puts id, aria-*, data-testid and title on the trigger so labels resolve", () => {
    render(
      <>
        <label htmlFor="plan">Plan</label>
        <SelectField
          id="plan"
          data-testid="admin-plan-select-u1"
          title="Change plan"
          aria-invalid
          aria-labelledby="plan-label"
          required
          value="PRO"
          onValueChange={() => {}}
          options={[{ value: "PRO", label: "Pro" }]}
        />
        <span id="plan-label">Plan label</span>
      </>,
    );
    const t = screen.getByTestId("admin-plan-select-u1");
    expect(t).toHaveAttribute("role", "combobox");
    expect(t).toHaveAttribute("id", "plan");
    expect(t).toHaveAttribute("title", "Change plan");
    expect(t).toHaveAttribute("aria-invalid", "true");
    expect(t).toHaveAttribute("aria-required", "true");
    expect(t).toHaveAttribute("aria-labelledby", "plan-label");
  });

  it("label htmlFor resolves via getByLabelText when no aria-labelledby is set", () => {
    render(
      <>
        <label htmlFor="tz">Time zone</label>
        <SelectField id="tz" value="" onValueChange={() => {}} options={[{ value: "UTC", label: "UTC" }]} />
      </>,
    );
    expect(screen.getByLabelText("Time zone")).toHaveAttribute("role", "combobox");
  });

  it("disabled reaches the trigger and the menu cannot open", () => {
    render(<Controlled disabled />);
    expect(trigger()).toBeDisabled();
    fireEvent.click(trigger());
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("merges className into the trigger and fires onOpenChange", async () => {
    const onOpen = vi.fn();
    render(<Controlled className="h-7 rounded-full px-2 text-xs" onOpenChange={onOpen} />);
    expect(trigger().className).toContain("rounded-full");
    expect(trigger().className).toContain("h-7");
    expect(trigger().className).not.toMatch(/(^|\s)h-9(\s|$)/);
    fireEvent.click(trigger());
    expect(onOpen).toHaveBeenCalledWith(true);
  });
});

describe("SelectField: keyboard", () => {
  it("opens with ArrowDown and selects with Enter", async () => {
    const spy = vi.fn();
    render(<Controlled onSpy={spy} />);
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "ArrowDown" });
    const option = await screen.findByRole("option", { name: "Krea" });
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
    expect(spy).toHaveBeenCalledWith("d2");
    expect(selectedText(trigger())).toBe("Krea");
  });
});

describe("SelectField: stopPropagation", () => {
  // Radix's trigger pointerdown handler calls these; jsdom has neither.
  beforeAll(() => {
    Element.prototype.hasPointerCapture ??= () => false;
    Element.prototype.releasePointerCapture ??= () => {};
  });

  it("keeps trigger and option clicks/pointerdowns from reaching a clickable parent", async () => {
    const onCardClick = vi.fn();
    const onCardPointer = vi.fn();
    const spy = vi.fn();
    render(
      <div onClick={onCardClick} onPointerDown={onCardPointer}>
        <Controlled stopPropagation onSpy={spy} />
      </div>,
    );
    fireEvent.pointerDown(trigger());
    fireEvent.click(trigger());
    const option = await screen.findByRole("option", { name: "Teamily" });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    expect(spy).toHaveBeenCalledWith("d1");
    expect(onCardClick).not.toHaveBeenCalled();
    expect(onCardPointer).not.toHaveBeenCalled();
  });

  it("without the flag, a trigger click does bubble (proves the test can fail)", () => {
    const onCardClick = vi.fn();
    render(
      <div onClick={onCardClick}>
        <Controlled />
      </div>,
    );
    fireEvent.click(trigger());
    expect(onCardClick).toHaveBeenCalled();
  });
});
