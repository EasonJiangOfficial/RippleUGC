"use client";

/**
 * ColorPicker — the ONE colour picker in the product.
 *
 * It was two: a swatch-only popover hand-rolled inside the campaign page, and a
 * hex-text-field-plus-preview in the Creator status settings card. The owner
 * asked for the campaign one to be reused rather than a third built, so the
 * campaign popover moved here and grew the two things it was missing (a
 * draggable picker, a typed hex field). Both call sites now render this file.
 *
 * Three ways to set a colour, all writing the same `#rrggbb`:
 *   1. DRAG — the native `<input type="color">`. It is the platform's own
 *      draggable picker (gradient area + hue slider on every OS we ship to),
 *      it is keyboard- and screen-reader-accessible for free, and it costs no
 *      dependency. There is no reason to hand-roll an HSV canvas.
 *   2. TYPE — a hex field that takes `#4f7df0`, `4f7df0` or `#abc`.
 *   3. PICK — the default palette below.
 *
 * WHAT THIS COMPONENT DOES NOT DO: clamp for contrast. The stored value is the
 * owner's exact choice and stays that way — see lib/campaign-edge-color.ts.
 * Clamping happens at RENDER time, at each surface, against the surface that
 * one actually sits on. A picker that clamped on save would quietly rewrite the
 * data and still be wrong for the other theme.
 */
import { useEffect, useState, type ReactNode } from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/shadcn/popover";
import { normalizeHex } from "@/components/ui/HexColorInput";
import { cn } from "@/lib/utils";

/**
 * The default palette, shared by every picker.
 *
 * Slot 1 is the live action blue `#0a66ed`. It replaced `#3b82f6`, the blue
 * this redesign retired: that value was still the default on three separate
 * surfaces, so a creator who never opened the picker got a colour the rest of
 * the product no longer uses anywhere.
 */
export const DEFAULT_COLOR_SWATCHES = [
  "#0a66ed",
  "#2563eb",
  "#8b5cf6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#06b6d4",
  "#84cc16",
] as const;

/** The first swatch: what a new, never-picked colour starts as. */
export const DEFAULT_COLOR: string = DEFAULT_COLOR_SWATCHES[0];

/**
 * The picker body: drag, type, pick. Rendered inside whatever floating
 * container the call site already has (the campaign header has its own), so
 * this component owns no popover of its own.
 */
export function ColorPickerPanel({
  value,
  onChange,
  swatches = DEFAULT_COLOR_SWATCHES,
  disabled = false,
  idPrefix = "color",
  footer,
}: {
  value: string;
  onChange: (hex: string) => void;
  swatches?: readonly string[];
  disabled?: boolean;
  /** Prefix for the label/input association; unique per mounted picker. */
  idPrefix?: string;
  /** Extra controls under the palette (the campaign picker's image actions). */
  footer?: ReactNode;
}) {
  // The hex field is uncontrolled while it holds a partial value ("#4f7") so
  // typing is not fought by the parent; it re-syncs whenever the committed
  // value changes from outside (a swatch click, a drag).
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);

  const commit = (raw: string) => {
    setText(raw);
    const next = normalizeHex(raw);
    if (next) onChange(next);
  };

  const current = normalizeHex(value) ?? DEFAULT_COLOR;

  return (
    <div className="space-y-3">
      {/* Drag + type, on one row. */}
      <div className="flex items-center gap-2">
        {/* The native picker IS the draggable one. `h-9 w-9` matches the
            swatch well beside it so the row reads as one control. Safari
            paints its own inner padding on type=color, hence the inset trick
            rather than a bare border. */}
        <label
          htmlFor={`${idPrefix}-drag`}
          className={cn(
            "relative block h-9 w-9 shrink-0 cursor-pointer overflow-hidden rounded-lg border border-themed",
            disabled && "pointer-events-none opacity-50",
          )}
          style={{ backgroundColor: current }}
          title="Open the colour picker"
        >
          <span className="sr-only">Pick a colour</span>
          <input
            id={`${idPrefix}-drag`}
            type="color"
            value={current}
            disabled={disabled}
            onChange={(e) => commit(e.target.value)}
            aria-label="Pick a colour"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>

        <input
          type="text"
          value={text}
          disabled={disabled}
          onChange={(e) => commit(e.target.value)}
          onBlur={() => setText(normalizeHex(text) ?? value)}
          placeholder="#0a66ed"
          maxLength={7}
          spellCheck={false}
          aria-label="Hex colour code"
          className="glass-input h-9 w-full min-w-0 rounded-lg px-2.5 font-mono text-caption text-themed"
        />
      </div>

      {/* The default palette. Fixed-width column tracks, NOT grid-cols-4:
          `minmax(0,1fr)` tracks collapse to zero width inside a shrink-to-fit
          popover and stack all eight swatches on top of each other. */}
      <div
        className="grid gap-2"
        style={{ gridTemplateColumns: "repeat(4, 1.75rem)" }}
      >
        {swatches.map((swatch) => (
          <button
            key={swatch}
            type="button"
            disabled={disabled}
            onClick={() => onChange(swatch)}
            aria-label={`Set colour ${swatch}`}
            aria-pressed={current.toLowerCase() === swatch.toLowerCase()}
            className={cn(
              "h-7 w-7 rounded-full transition-transform duration-state ease-state hover:scale-110 disabled:opacity-50",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
              current.toLowerCase() === swatch.toLowerCase() &&
                "ring-2 ring-themed ring-offset-2 ring-offset-[var(--background)]",
            )}
            style={{ backgroundColor: swatch }}
          />
        ))}
      </div>

      {footer}
    </div>
  );
}

/**
 * The panel plus a swatch trigger, for call sites with no popover of their own.
 * Radix owns click-away, Escape and focus return, so none of that is
 * hand-rolled here.
 */
export function ColorPickerPopover({
  value,
  onChange,
  swatches,
  disabled = false,
  ariaLabel,
  idPrefix = "color",
  invalid = false,
  triggerClassName,
}: {
  value: string;
  onChange: (hex: string) => void;
  swatches?: readonly string[];
  disabled?: boolean;
  ariaLabel: string;
  idPrefix?: string;
  /** Draw the trigger as invalid (the typed hex is not a colour yet). */
  invalid?: boolean;
  triggerClassName?: string;
}) {
  const preview = normalizeHex(value);

  return (
    <Popover>
      <PopoverTrigger
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        className={cn(
          "h-9 w-9 shrink-0 rounded-lg transition-transform duration-state ease-state hover:scale-105 disabled:opacity-50",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]",
          preview && !invalid
            ? "border border-themed"
            : "border-2 border-dashed border-[var(--color-danger)]",
          triggerClassName,
        )}
        style={preview && !invalid ? { backgroundColor: preview } : undefined}
      />
      <PopoverContent align="start" className="w-56">
        <ColorPickerPanel
          value={value}
          onChange={onChange}
          swatches={swatches}
          disabled={disabled}
          idPrefix={idPrefix}
        />
      </PopoverContent>
    </Popover>
  );
}
