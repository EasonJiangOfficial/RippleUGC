"use client";

import * as React from "react";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

/**
 * The app's one "pick a value" dropdown for call sites that used to be a
 * native `<select>` (owner 2026-10-29: "the ui need to match"). It is the
 * shadcn/Radix Select the planner and composer already use, behind an
 * options-array API, with the native-select semantics Radix lacks:
 *
 * (1) "" is a real value. Radix reserves "" for "show the placeholder" and a
 *     SelectItem with value "" throws, so a "" option renders as
 *     `SELECT_FIELD_EMPTY` and maps back to "" in `onValueChange`. Callers
 *     never see the sentinel (generalises VideosStep's NO_DEAL_VALUE).
 * (2) Action pickers: pass `value=""` always and act in `onValueChange`; the
 *     controlled "" snaps the trigger back to the placeholder after each pick.
 * (3) `name` is NOT given to Radix (its hidden bubble <select> would submit
 *     the sentinel). A hidden input carries the real value for FormData.
 * (4) Option groups render as SelectGroup + SelectLabel; only listed options
 *     are ever disabled.
 * (5) id / aria-* / data-testid / title land on the trigger, so label htmlFor,
 *     getByLabelText and getByTestId keep resolving.
 * (6) Numeric values: pass String(n), parse in onValueChange.
 *
 * Tests drive it with `__tests__/helpers/select-field.ts`.
 */
export const SELECT_FIELD_EMPTY = "__select_empty__";

export type SelectFieldOption = {
  value: string;
  label: React.ReactNode;
  /** Typeahead text. Defaults to the label when it is a string; pass it when the label is a node. */
  textValue?: string;
  disabled?: boolean;
  title?: string;
};

export type SelectFieldGroup = { group: string; options: SelectFieldOption[] };

export type SelectFieldProps = {
  value: string | undefined;
  onValueChange: (value: string) => void;
  options: Array<SelectFieldOption | SelectFieldGroup>;
  placeholder?: React.ReactNode;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-invalid"?: boolean;
  "data-testid"?: string;
  title?: string;
  /** Trigger className, merged by cn() (sizes, pill looks). */
  className?: string;
  contentClassName?: string;
  onOpenChange?: (open: boolean) => void;
  /** Stop click + pointerdown from reaching a clickable parent (card, row). */
  stopPropagation?: boolean;
  children?: never;
};

function isGroup(o: SelectFieldOption | SelectFieldGroup): o is SelectFieldGroup {
  return "group" in o;
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

export function SelectField({
  value,
  onValueChange,
  options,
  placeholder,
  name,
  required,
  disabled,
  className,
  contentClassName,
  onOpenChange,
  stopPropagation,
  ...triggerProps
}: SelectFieldProps) {
  const hasEmptyOption = options.some((o) =>
    isGroup(o) ? o.options.some((x) => x.value === "") : o.value === "",
  );
  // Never undefined: the Root must stay controlled for its whole life.
  const radixValue = value ? value : hasEmptyOption ? SELECT_FIELD_EMPTY : "";

  const handleChange = (next: string) => {
    // Radix can emit "" itself (form reset / autofill on its bubble select).
    // A user pick of the "" option always arrives as the sentinel, so a bare
    // "" is never a pick and must not reach the caller.
    if (next === "") return;
    onValueChange(next === SELECT_FIELD_EMPTY ? "" : next);
  };

  const renderItem = (o: SelectFieldOption) => (
    <SelectItem
      key={o.value === "" ? SELECT_FIELD_EMPTY : o.value}
      value={o.value === "" ? SELECT_FIELD_EMPTY : o.value}
      disabled={o.disabled}
      title={o.title}
      textValue={o.textValue ?? (typeof o.label === "string" ? o.label : undefined)}
    >
      {o.label}
    </SelectItem>
  );

  return (
    <>
      <Select
        value={radixValue}
        onValueChange={handleChange}
        required={required}
        disabled={disabled}
        onOpenChange={onOpenChange}
      >
        <SelectTrigger
          {...triggerProps}
          aria-required={required || undefined}
          className={className}
          onClick={stopPropagation ? stop : undefined}
          onPointerDown={stopPropagation ? stop : undefined}
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent
          className={contentClassName}
          // The menu is portalled, but React events still bubble through the
          // React tree, so an option click would reach the parent card too.
          onClick={stopPropagation ? stop : undefined}
          onPointerDown={stopPropagation ? stop : undefined}
        >
          {options.map((o) =>
            isGroup(o) ? (
              <SelectGroup key={`group:${o.group}`}>
                <SelectLabel>{o.group}</SelectLabel>
                {o.options.map(renderItem)}
              </SelectGroup>
            ) : (
              renderItem(o)
            ),
          )}
        </SelectContent>
      </Select>
      {name ? <input type="hidden" name={name} value={value ?? ""} /> : null}
    </>
  );
}
