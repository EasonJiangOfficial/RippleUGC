// @vitest-environment jsdom
/**
 * The shared UGC deal filter (CampaignFilterSelect) on the app's Radix Select
 * (owner, 2026-10-29: *"it should look like the other ones across the ui for
 * dropdown"*). Pinned here, once for all four consumers:
 *   - keyboard only: Tab-focusable trigger, Enter / ArrowDown open it, arrows
 *     move, Enter picks, Escape closes without a change;
 *   - the value contract: "" is "All UGC deals" both ways;
 *   - the closed trigger ellipsises a long name instead of clipping it.
 */
import React, { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CampaignFilterSelect } from "@/components/dashboard/RangeControls";

const OPTIONS = [
  { id: "d1", name: "Phrasly", group: "Your UGC deals" },
  { id: "d2", name: "Acme · Glow Serum", group: "All UGC deals on Ripple" },
];

function Harness({ onChange }: { onChange: (id: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <CampaignFilterSelect
      options={OPTIONS}
      value={value}
      onChange={(id) => {
        setValue(id);
        onChange(id);
      }}
    />
  );
}

const trigger = () => screen.getByRole("combobox", { name: "Filter by UGC deal" });

async function focusedOption(name: string) {
  const opt = await screen.findByRole("option", { name });
  await waitFor(() => expect(document.activeElement).toBe(opt));
  return opt;
}

describe("CampaignFilterSelect — keyboard", () => {
  it("is a focusable button with an accessible name", () => {
    render(<Harness onChange={vi.fn()} />);
    const t = trigger();
    expect(t.tagName).toBe("BUTTON");
    t.focus();
    expect(document.activeElement).toBe(t);
    expect(t).toHaveTextContent("All UGC deals");
  });

  it("Enter opens, ArrowDown moves, Enter picks; picking All sends \"\"", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    trigger().focus();
    fireEvent.keyDown(trigger(), { key: "Enter" });
    const all = await focusedOption("All UGC deals");
    fireEvent.keyDown(all, { key: "ArrowDown" });
    const phrasly = await focusedOption("Phrasly");
    fireEvent.keyDown(phrasly, { key: "ArrowDown" });
    const acme = await focusedOption("Acme · Glow Serum");
    fireEvent.keyDown(acme, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onChange).toHaveBeenLastCalledWith("d2");
    expect(trigger()).toHaveTextContent("Acme · Glow Serum");

    // ArrowDown opens too, on the current deal; ArrowUp twice reaches All.
    fireEvent.keyDown(trigger(), { key: "ArrowDown" });
    const cur = await focusedOption("Acme · Glow Serum");
    fireEvent.keyDown(cur, { key: "ArrowUp" });
    const up = await focusedOption("Phrasly");
    fireEvent.keyDown(up, { key: "ArrowUp" });
    const top = await focusedOption("All UGC deals");
    fireEvent.keyDown(top, { key: "Enter" });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(""));
    expect(trigger()).toHaveTextContent("All UGC deals");
  });

  it("Escape closes without a change", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(trigger(), { key: "Enter" });
    const all = await focusedOption("All UGC deals");
    fireEvent.keyDown(all, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("CampaignFilterSelect — closed trigger", () => {
  it("ellipsises the chosen name rather than clipping it mid-letter", () => {
    render(<CampaignFilterSelect options={OPTIONS} value="d2" onChange={vi.fn()} />);
    const value = trigger().querySelector(":scope > span")!;
    expect(value).toHaveTextContent("Acme · Glow Serum");
    expect(trigger().className).toContain("[&>span]:truncate");
    expect(trigger().className).toContain("[&>span]:!block");
  });
});

describe("CampaignFilterSelect — name, fallback, tooltips, size", () => {
  it("is named by a real visually hidden <label>, not aria-label, and its text is the value", () => {
    render(<CampaignFilterSelect options={OPTIONS} value="d1" onChange={vi.fn()} />);
    const t = trigger();
    expect(t).not.toHaveAttribute("aria-label");
    const label = document.querySelector(`label[for="${t.id}"]`)!;
    expect(label).toHaveClass("sr-only");
    expect(label).toHaveTextContent("Filter by UGC deal");
    expect(t).toHaveTextContent("Phrasly");
  });

  it("an id no option carries shows All UGC deals, as the native select did", () => {
    render(<CampaignFilterSelect options={OPTIONS} value="gone" onChange={vi.fn()} />);
    expect(trigger()).toHaveTextContent("All UGC deals");
    expect(trigger()).toHaveAttribute("title", "All UGC deals");
  });

  it("the trigger and each item carry the full name in title; the popup width is capped", async () => {
    render(<CampaignFilterSelect options={OPTIONS} value="d2" onChange={vi.fn()} />);
    expect(trigger()).toHaveAttribute("title", "Acme · Glow Serum");
    fireEvent.keyDown(trigger(), { key: "Enter" });
    const opt = await screen.findByRole("option", { name: "Phrasly" });
    expect(opt).toHaveAttribute("title", "Phrasly");
    expect(screen.getByRole("listbox").className).toContain(
      "max-w-[min(24rem,var(--radix-popper-available-width))]",
    );
  });

  it("uses the app's standard h-9 trigger (no h-8 override)", () => {
    render(<CampaignFilterSelect options={OPTIONS} value="" onChange={vi.fn()} />);
    expect(trigger()).toHaveClass("h-9");
    expect(trigger()).not.toHaveClass("h-8");
  });
});
