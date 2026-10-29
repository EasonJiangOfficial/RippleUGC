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
 * (7) A value that matches no option (stale id, options still loading) shows
 *     the placeholder, not a blank trigger. A native <select> would show its
 *     FIRST option there while state still holds the old value, so when
 *     converting, check the initial state: if it is "" and there is no
 *     placeholder or "" option, seed it with the first option's value.
 * (8) `required` only sets aria-required. It is NOT given to Radix: its hidden
 *     bubble <select> would block native submit with a validation bubble on a
 *     1px invisible element, and it would count the "" option (sentinel) as
 *     filled. Validate in the submit handler.
 * (9) Inside a <form>, Radix renders a hidden bubble <select> right after the
 *     trigger that dispatches a bubbling native "change" whose target.value is
 *     the sentinel. One document capture listener stops that event before any
 *     ancestor (React `<form onChange>` or a raw listener) sees it. There is no
 *     wrapper element: the trigger stays a direct child of its parent, so
 *     space-y-* margins and peer-* selectors work as they did on the <select>.
 * (10) `stopPropagation` stops click, pointerdown, pointerup and keydown on the
 *     trigger and the menu, so a clickable card/row never opens with it.
 * (11) No options: the menu shows one disabled "Nothing to choose yet" row,
 *     never an empty sliver that reads as broken.
 *
 * Tests drive it with `__tests__/helpers/select-field.ts`.
 */
export const SELECT_FIELD_EMPTY = "__select_empty__";
const SELECT_FIELD_NONE = "__select_none__";

export type SelectFieldOption = {
  value: string;
  label: React.ReactNode;
  /** Typeahead text. Defaults to the label when it is a string; pass it when the label is a node. */
  textValue?: string;
  disabled?: boolean;
  /** Tooltip on the whole row. A disabled row only shows it with `hoverable`. */
  title?: string;
  /** Let a disabled row take hover, so its `title` tooltip shows anywhere on
   *  the row. It still cannot be picked. */
  hoverable?: boolean;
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
  /** Stop click/pointer/key events from reaching a clickable parent (card, row). */
  stopPropagation?: boolean;
  children?: never;
};

function isGroup(o: SelectFieldOption | SelectFieldGroup): o is SelectFieldGroup {
  return "group" in o;
}

const stop = (e: React.SyntheticEvent) => e.stopPropagation();
const stopHandlers = {
  onClick: stop,
  onPointerDown: stop,
  onPointerUp: stop,
  onKeyDown: stop,
};

const MARK = "data-select-field";
let bubbleGuardInstalled = false;
/** Rule 9. Radix puts its bubble <select> immediately after the trigger. */
function installBubbleGuard() {
  if (bubbleGuardInstalled || typeof document === "undefined") return;
  bubbleGuardInstalled = true;
  document.addEventListener(
    "change",
    (e) => {
      const t = e.target;
      if (t instanceof HTMLSelectElement && t.previousElementSibling?.hasAttribute(MARK)) {
        e.stopPropagation();
      }
    },
    true,
  );
}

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
  const values = new Set(options.flatMap((o) => (isGroup(o) ? o.options : [o]).map((x) => x.value)));
  if (
    process.env.NODE_ENV !== "production" &&
    (values.has(SELECT_FIELD_EMPTY) || values.has(SELECT_FIELD_NONE))
  ) {
    throw new Error(`SelectField: "${SELECT_FIELD_EMPTY}" and "${SELECT_FIELD_NONE}" are reserved option values`);
  }
  // Never undefined: the Root must stay controlled for its whole life. A value
  // outside the options falls back to "" so Radix shows the placeholder.
  const radixValue = value
    ? values.has(value)
      ? value
      : ""
    : values.has("")
      ? SELECT_FIELD_EMPTY
      : "";

  React.useEffect(installBubbleGuard, []);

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
      className={o.hoverable ? "data-[disabled]:pointer-events-auto" : undefined}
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
        disabled={disabled}
        onOpenChange={onOpenChange}
      >
        <SelectTrigger
          {...triggerProps}
          aria-required={required || undefined}
          {...{ [MARK]: "" }}
          className={className}
          {...(stopPropagation ? stopHandlers : null)}
        >
          {/* truncate: the base trigger is nowrap, so its line-clamp never draws
              an ellipsis and a long label is cut mid-letter. */}
          <SelectValue className="truncate" placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent
          className={contentClassName}
          // The menu is portalled, but React events still bubble through the
          // React tree, so an option click would reach the parent card too.
          {...(stopPropagation ? stopHandlers : null)}
        >
          {values.size === 0 ? (
            <SelectItem value={SELECT_FIELD_NONE} disabled>
              Nothing to choose yet
            </SelectItem>
          ) : null}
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
