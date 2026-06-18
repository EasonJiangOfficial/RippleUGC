// @vitest-environment jsdom
/**
 * Tests for HexColorInput — the swatch + paste-able hex field.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { HexColorInput, normalizeHex } from "@/components/ui/HexColorInput";

afterEach(cleanup);

describe("normalizeHex", () => {
  it("accepts #RRGGBB, with/without #, any case", () => {
    expect(normalizeHex("#7C3AED")).toBe("#7c3aed");
    expect(normalizeHex("7c3aed")).toBe("#7c3aed");
    expect(normalizeHex("  #06B6D4  ")).toBe("#06b6d4");
  });
  it("expands #RGB → #RRGGBB", () => {
    expect(normalizeHex("#abc")).toBe("#aabbcc");
    expect(normalizeHex("f0a")).toBe("#ff00aa");
  });
  it("rejects invalid input", () => {
    expect(normalizeHex("nope")).toBeNull();
    expect(normalizeHex("#12")).toBeNull();
    expect(normalizeHex("#1234567")).toBeNull();
    expect(normalizeHex("")).toBeNull();
  });
});

describe("HexColorInput", () => {
  it("renders a swatch + text field showing the value", () => {
    render(<HexColorInput value="#7c3aed" onChange={() => {}} ariaLabel="Primary color" />);
    const text = screen.getByLabelText("Primary color") as HTMLInputElement;
    expect(text.value).toBe("#7c3aed");
  });

  it("emits a normalized hex when a valid code is pasted/typed", () => {
    const onChange = vi.fn();
    render(<HexColorInput value="#000000" onChange={onChange} ariaLabel="Color" />);
    fireEvent.change(screen.getByLabelText("Color"), { target: { value: "7C3AED" } });
    expect(onChange).toHaveBeenCalledWith("#7c3aed");
  });

  it("does NOT emit while the text is invalid/partial", () => {
    const onChange = vi.fn();
    render(<HexColorInput value="#000000" onChange={onChange} ariaLabel="Color" />);
    fireEvent.change(screen.getByLabelText("Color"), { target: { value: "#7c3" } }); // 3 hex digits after # but only 3 → wait, valid #RGB? "7c3" is valid 3-digit
    onChange.mockClear();
    fireEvent.change(screen.getByLabelText("Color"), { target: { value: "#7c3a" } }); // 4 digits → invalid
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reverts to the committed value on blur of invalid text", () => {
    render(<HexColorInput value="#112233" onChange={() => {}} ariaLabel="Color" />);
    const text = screen.getByLabelText("Color") as HTMLInputElement;
    fireEvent.change(text, { target: { value: "garbage" } });
    fireEvent.blur(text);
    expect(text.value).toBe("#112233");
  });
});
