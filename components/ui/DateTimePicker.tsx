"use client";

/**
 * THEMING: tokens, not a manual switch.
 *
 * This component used to carry ~32 `isLight ? … : …` ternaries, justified by a
 * comment stating: "The popover is portaled to document.body, so it can't
 * inherit the trigger's surrounding theme via CSS — it must be told which mode
 * to render."
 *
 * That premise was FALSE, and it was measured rather than argued. The theme
 * class is applied to `document.documentElement` (lib/theme-context.tsx), the
 * tokens are declared under `:root, .light` and `.dark` (app/globals.css), and
 * <body> is a CHILD of <html> — so a body portal inherits them like any other
 * node. Appending a div to document.body in a real browser and reading its
 * computed style gave one value per theme, whatever those values happen to be
 * — which is the whole point, and why the specimen table that used to sit here
 * has been removed. It quoted `--surface #0d1220` and `text-themed
 * rgb(230,232,236)` for Night; V2.2 warmed both, then V2.2.1 cooled them back
 * to a blue-leading near-black (`#11121A`, `rgb(231,232,237)`)
 * and the table went on advertising the pre-warming palette. A docblock that
 * restates token values is a second copy of the palette with no test behind it.
 * app/globals.css is the source; read it there.
 *
 * So every branch was choosing between two values the cascade already knew.
 * The ternaries are gone and the classes are tokens.
 *
 * The `theme` PROP went with them: no caller ever passed it, and the cascade
 * already delivers the right mode.
 */
import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useId, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  Calendar,
  Clock,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import {
  format,
  addHours,
  addDays,
  isSameDay,
  isBefore,
  addMonths,
  subMonths,
  isSameMonth,
} from "date-fns";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  buildCalendarGrid,
  isAfterDay,
  isBeforeDay,
  isPastDay,
  isTodayCell,
  parseDatetimeLocal,
} from "@/lib/calendar-grid";
import { computePopoverPlacement } from "@/lib/popover-placement";

// Default lead is 0 (any future time accepted). Callers pass `minLeadMinutes`
// to enforce a buffer — e.g., the post planner sets this to 5 when warmup is
// enabled (warmup runs before publish), or 0 when it's disabled.
const DEFAULT_MIN_LEAD_MINUTES = 0;

/**
 * "180 minutes" is not how anyone says three hours, and the boosted rail's lead
 * time (owner, 2026-08-31) is exactly that — see `lib/scheduling/lead-time.ts`.
 * Hours read as hours and the remainder as minutes; under an hour stays minutes.
 */
export function leadPhrase(minutes: number): string {
  const m = minutes % 60;
  const mins = `${m} minute${m === 1 ? "" : "s"}`;
  if (minutes < 60) return mins;
  const h = Math.floor(minutes / 60);
  // The held Boosted floor is 250 minutes: "4 hours 10 minutes", never "250 minutes".
  return `${h} hour${h === 1 ? "" : "s"}${m ? ` ${mins}` : ""}`;
}

/* ─── Types ──────────────────────────────────────────────────────────────────── */

interface DateTimePickerProps {
  readonly value: string; // "YYYY-MM-DDTHH:MM"
  readonly onChange: (value: string) => void;
  readonly min?: string;
  readonly max?: string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly placeholder?: string;
  readonly size?: "default" | "sm";
  readonly dateOnly?: boolean;
  /**
   * Time-only mode: the calendar, the view tabs and the quick picks are all
   * hidden, and the popover opens straight onto the hour/minute/AM-PM face.
   *
   * For a RECURRING wall-clock time that has no day attached — a VA shift
   * start, an auto-post slot, a weekly meeting. Those five surfaces were the
   * last native `<input type="time">` in the app, and a native time input
   * draws the same browser-owned chrome the native calendar did: a
   * `::-webkit-calendar-picker-indicator` glyph we do not draw, an OS-painted
   * drop-down, a zero-padded `09:00 AM` we cannot restyle, and an empty state
   * that reads `--:-- --` because the placeholder is the browser's, not ours.
   *
   * Callers should use `components/ui/TimeField.tsx`, which speaks plain
   * `HH:MM` and anchors the date part for you, rather than this flag directly.
   */
  readonly timeOnly?: boolean;
  readonly allowPast?: boolean;
  /**
   * Minimum minutes ahead of "now" the user is allowed to schedule.
   * Defaults to 0 — any future time is accepted. Pass 5 when warmup
   * is enabled (so pre-post warmup has time to run), 0 otherwise.
   */
  readonly minLeadMinutes?: number;
  /**
   * Opt-in: a MOUSE hover over the trigger opens the popover (owner request on
   * the planner row — "just have it show up when I hover").
   *
   * Hover is an ADDITION, never the only way in. The trigger is a real
   * `<button>`, so tap and Enter/Space open it on touch and keyboard exactly as
   * they do without this flag; the hover path is gated on
   * `pointerType === "mouse"` precisely so a tap can't open-then-immediately-
   * close by firing a synthetic `pointerenter` right before its `click`.
   *
   * Closing is deliberately conservative: a click/Enter PINS the popover open,
   * and even an unpinned one refuses to close while focus is inside it, so
   * moving the mouse away mid-edit can never yank the calendar out from under
   * a keyboard user.
   */
  readonly openOnHover?: boolean;
  /**
   * Replaces the default trigger body (calendar icon + formatted value). Use
   * when the host has its own idea of how the value should read — e.g. the
   * planner row, which shows "Aug 5, 9:00 AM" in a 130px column and cannot
   * afford the picker's longer "Aug 5, 2026 at 9:00 AM".
   */
  readonly triggerContent?: React.ReactNode;
  /**
   * Accessible name for the trigger. Without it the name is just the date,
   * which announces as a value rather than as something you can change.
   */
  readonly triggerAriaLabel?: string;
  /**
   * `"input"` (default) keeps the bordered field look. `"bare"` drops ALL
   * built-in trigger styling and uses `className` alone — for hosts that want
   * the value to read as plain text until it is hovered or focused.
   */
  readonly triggerVariant?: "input" | "bare";
  /**
   * Save only on Done (or a quick pick). Arrows, typed digits, AM/PM and a day
   * click change a draft inside the popover; closing without Done discards it.
   * For callers whose `onChange` WRITES (the planner's date cell PATCHes the
   * post). Owner, 2026-10-16: *"it's changing and confirming without me
   * clicking done"*: every arrow press there was a reschedule, and on a boosted
   * post a slot check or a Swello edit. Form callers that only hold state keep
   * the live behaviour.
   */
  readonly commitOnDone?: boolean;
}

type View = "calendar" | "time";

/** Hover-open feel: slow enough not to fire while scanning a list of rows. */
const HOVER_OPEN_DELAY_MS = 140;
/** Grace period to cross the gap between trigger and portaled popover. */
const HOVER_CLOSE_DELAY_MS = 220;

/* ─── Helpers ────────────────────────────────────────────────────────────────── */

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function toDatetimeLocal(date: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function to12Hour(hour24: number): { hour12: number; period: "AM" | "PM" } {
  const period = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 || 12;
  return { hour12, period };
}

function to24Hour(hour12: number, period: "AM" | "PM"): number {
  if (period === "AM") return hour12 === 12 ? 0 : hour12;
  return hour12 === 12 ? 12 : hour12 + 12;
}

/**
 * The private day a time-only value hangs off. Any day works — TimeField only
 * ever reads the `HH:MM` back out — but a FIXED one keeps the emitted string
 * stable across a midnight boundary instead of silently changing under an open
 * popover.
 */
function TIME_ONLY_ANCHOR(): Date {
  return new Date(2000, 0, 1);
}

function clampDate(date: Date, min: Date | null): Date {
  if (!min) return date;
  return isBefore(date, min) ? min : date;
}

/* ─── Component ──────────────────────────────────────────────────────────────── */

export function DateTimePicker({
  value,
  onChange,
  min,
  max,
  disabled = false,
  className,
  placeholder = "Select date & time",
  size = "default",
  dateOnly = false,
  timeOnly = false,
  allowPast = false,
  minLeadMinutes = DEFAULT_MIN_LEAD_MINUTES,
  openOnHover = false,
  triggerContent,
  triggerAriaLabel,
  triggerVariant = "input",
  commitOnDone = false,
}: DateTimePickerProps) {
  const minLeadMs = Math.max(0, minLeadMinutes) * 60 * 1000;
  const [isOpen, setIsOpen] = useState(false);
  // The min-lead refusal is said INLINE, on the popover, rather than through
  // the toast context. Two reasons, and the second is the one that mattered:
  //
  //  1. It is a validation message about the control you are looking at, and
  //     the popover is where you are looking. `components/editing/
  //     EditorJobsView.tsx` already chose this pattern for the same reason.
  //  2. `useToast()` THROWS without a `ToastProvider` above it, and
  //     `__tests__/no-native-date-inputs.guard.test.ts` now makes this picker
  //     the ONLY legal date or time control in `app/`, `components/` and
  //     `lib/`. A mandated control that hard-throws on a missing provider taxes
  //     every consumer: converting one meeting-time input took ten of
  //     CreatorInfoCard's tests down with "useToast must be used within a
  //     ToastProvider" until a mock was added. Dropping the dependency ends
  //     that class WITHOUT adding a toast export — 145 test files replace
  //     `@/lib/toast-context` wholesale with `vi.mock`, so any new export is
  //     `undefined` in all of them (tried and reverted once already).
  //
  // Nothing is lost: both call sites REFUSE the value independently, so the
  // notification never carried information the refusal did not.
  const [leadError, setLeadError] = useState<string | null>(null);
  const [view, setView] = useState<View>(timeOnly ? "time" : "calendar");
  const [viewMonth, setViewMonth] = useState(() => {
    const parsed = parseDatetimeLocal(value);
    return parsed ?? new Date();
  });

  // `commitOnDone`: the popover's own value until Done; null = the prop's.
  const [draft, setDraft] = useState<string | null>(null);
  const shownValue = commitOnDone && draft !== null ? draft : value;

  // Time editing state
  const selectedDate = useMemo(() => parseDatetimeLocal(shownValue), [shownValue]);
  const [editHour, setEditHour] = useState(() => {
    if (selectedDate) return to12Hour(selectedDate.getHours()).hour12;
    return 9;
  });
  const [editMinute, setEditMinute] = useState(() => {
    return selectedDate ? selectedDate.getMinutes() : 0;
  });
  const [editPeriod, setEditPeriod] = useState<"AM" | "PM">(() => {
    if (selectedDate) return to12Hour(selectedDate.getHours()).period;
    return "AM";
  });

  const minDate = useMemo(() => parseDatetimeLocal(min ?? ""), [min]);
  const maxDate = useMemo(() => parseDatetimeLocal(max ?? ""), [max]);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverPos, setPopoverPos] = useState({ top: 0, left: 0, width: 0 });
  const popoverId = `datetime-popover-${useId()}`;

  /* ── Open/close (hover mode is opt-in; everything else is unchanged) ─────── */

  /**
   * True once the user has COMMITTED to the popover with a click / Enter /
   * Space. A pinned popover ignores mouse-out entirely — otherwise drifting the
   * cursor while typing a time would close the thing mid-edit.
   */
  const pinnedRef = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set when the popover was opened by keyboard, so focus follows it in. */
  const focusOnOpenRef = useRef(false);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimer.current !== null) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }, []);

  /** Single close path — always drops the pin, so the next hover behaves. */
  const closePicker = useCallback(() => {
    clearHoverTimer();
    pinnedRef.current = false;
    setLeadError(null);
    setIsOpen(false);
  }, [clearHoverTimer]);

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

  const scheduleHoverOpen = useCallback(() => {
    clearHoverTimer();
    hoverTimer.current = setTimeout(() => setIsOpen(true), HOVER_OPEN_DELAY_MS);
  }, [clearHoverTimer]);

  const scheduleHoverClose = useCallback(() => {
    clearHoverTimer();
    hoverTimer.current = setTimeout(() => {
      if (pinnedRef.current) return;
      // Never steal an in-progress edit: if the user has tabbed into the hour
      // field (or onto the trigger), the mouse leaving is not a dismissal.
      const active =
        typeof document !== "undefined" ? document.activeElement : null;
      if (
        active &&
        (popoverRef.current?.contains(active) ||
          triggerRef.current?.contains(active))
      ) {
        return;
      }
      setIsOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearHoverTimer]);

  const handleTriggerClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      clearHoverTimer();
      if (!openOnHover) {
        setIsOpen((prev) => !prev);
        return;
      }
      // `detail === 0` is a keyboard-activated click (Enter / Space on a
      // button). Those get focus moved into the popover, because the portal
      // renders at the end of <body> — without this, Tab from the trigger would
      // walk past the calendar into the rest of the page.
      const viaKeyboard = e.detail === 0;
      if (pinnedRef.current) {
        pinnedRef.current = false;
        setIsOpen(false);
        return;
      }
      pinnedRef.current = true;
      focusOnOpenRef.current = viaKeyboard;
      setIsOpen(true);
    },
    [clearHoverTimer, openOnHover],
  );

  // Focus into the popover when it was opened from the keyboard.
  useEffect(() => {
    if (!isOpen || !focusOnOpenRef.current) return;
    focusOnOpenRef.current = false;
    const id = requestAnimationFrame(() => popoverRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [isOpen]);

  // Escape closes. PINNED (click, or keyboard-opened) also hands focus back
  // to the trigger and stops the key from reaching anything else — that's
  // correct because focus is plausibly inside the popover.
  //
  // UNPINNED (hover preview, via `openOnHover`): the user never asked for
  // this popover, so Escape wasn't aimed at it either — close the preview
  // only, no stopPropagation, no focus move, and let the key keep travelling
  // to whatever it was actually meant for (a modal, a slideout — several of
  // which listen on `window` for Escape and would otherwise never see it,
  // since `document` precedes `window` in the bubble path).
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (!pinnedRef.current) {
        closePicker();
        return;
      }
      e.stopPropagation();
      closePicker();
      triggerRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, closePicker]);

  // Sync time editing state when value changes externally
  useEffect(() => {
    const parsed = parseDatetimeLocal(value);
    if (parsed) {
      const { hour12, period } = to12Hour(parsed.getHours());
      setEditHour(hour12);
      setEditMinute(parsed.getMinutes());
      setEditPeriod(period);
      setViewMonth(parsed);
    }
  }, [value]);

  // Only a fallback for the very first measurement (before `popoverRef` has
  // a rendered height to read) — never the placement source of truth. The
  // hardcoded estimate standing in for the real height forever was the bug.
  const POPOVER_HEIGHT_FALLBACK = 420;

  // Calculate popover position — shares `computePopoverPlacement` with
  // StatusPicker's menu so both popovers get the "never overlap the
  // trigger" guarantee from one place.
  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();

    // Cap the popover width at 380px so it stays the compact original
    // size even when the trigger is inside a very wide container (e.g.
    // the new max-w-6xl PlannerSlideout). Without the cap, the calendar
    // grid stretches across the full slideout and Sun/Mon/Tue end up
    // hundreds of pixels apart.
    const triggerWidth = Math.max(rect.width, 320);
    const cappedWidth = Math.min(triggerWidth, 380);

    // Measure the popover's ACTUAL rendered height — it's already in the
    // DOM (portaled to document.body) by the time this runs. `offsetHeight`,
    // NOT `getBoundingClientRect().height`: the popover opens with
    // framer-motion's `initial={{ scale: 0.98 }}`, already applied at this
    // first paint, and a rect's height includes that transform —
    // undercounting the settled height by ~2% and placing the panel just far
    // enough into the trigger to reproduce the exact bug being fixed here.
    // `offsetHeight` is the untransformed layout box, immune to it.
    const measuredHeight = popoverRef.current?.offsetHeight;
    const popoverHeight =
      measuredHeight && measuredHeight > 0 ? measuredHeight : POPOVER_HEIGHT_FALLBACK;

    const { top, left } = computePopoverPlacement(
      rect,
      { width: cappedWidth, height: popoverHeight },
      { width: window.innerWidth, height: window.innerHeight },
    );

    setPopoverPos({ top, left, width: cappedWidth });
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
      window.addEventListener("scroll", updatePosition, true);
      window.addEventListener("resize", updatePosition);
      return () => {
        window.removeEventListener("scroll", updatePosition, true);
        window.removeEventListener("resize", updatePosition);
      };
    }
  }, [isOpen, updatePosition]);

  // Click outside to close
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        popoverRef.current &&
        !popoverRef.current.contains(target)
      ) {
        closePicker();
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen, closePicker]);

  // Reset view to calendar when opening (not when value changes)
  const prevOpen = useRef(false);
  useEffect(() => {
    if (isOpen && !prevOpen.current) {
      setView(timeOnly ? "time" : "calendar");
      const parsed = parseDatetimeLocal(value);
      if (parsed) setViewMonth(parsed);
    }
    prevOpen.current = isOpen;
  }, [isOpen, value, timeOnly]);

  /* ── Emit value ───────────────────────────────────────────────────────────── */

  const emitValue = useCallback(
    (date: Date) => {
      const next = toDatetimeLocal(clampDate(date, minDate));
      if (commitOnDone) setDraft(next);
      else onChange(next);
    },
    [onChange, minDate, commitOnDone]
  );

  /** The one save in `commitOnDone` mode (Done, a quick pick, a date-only day). */
  const commitDate = useCallback(
    (date: Date) => {
      setDraft(null);
      onChange(toDatetimeLocal(clampDate(date, minDate)));
    },
    [onChange, minDate]
  );

  // Every close (Done, click outside, Escape, hover-out) drops an unsaved
  // draft and puts the fields back on the saved value.
  useEffect(() => {
    if (isOpen || !commitOnDone) return;
    setDraft(null);
    const parsed = parseDatetimeLocal(value);
    if (parsed) {
      const { hour12, period } = to12Hour(parsed.getHours());
      setEditHour(hour12);
      setEditMinute(parsed.getMinutes());
      setEditPeriod(period);
    }
    // `value` deliberately omitted: this runs on close, not on every save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, commitOnDone]);

  /* ── Calendar handlers ────────────────────────────────────────────────────── */

  const handleDayClick = useCallback(
    (day: Date) => {
      // Preserve existing time or default to 9:00 AM
      const hours = selectedDate ? selectedDate.getHours() : to24Hour(editHour, editPeriod);
      const minutes = selectedDate ? selectedDate.getMinutes() : editMinute;

      const newDate = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        hours,
        minutes
      );
      emitValue(newDate);
      if (dateOnly) {
        if (commitOnDone) commitDate(newDate);
        closePicker();
      } else {
        setView("time");
      }
    },
    [selectedDate, editHour, editMinute, editPeriod, emitValue, dateOnly, closePicker, commitOnDone, commitDate]
  );

  const handlePrevMonth = useCallback(() => {
    setViewMonth((prev) => subMonths(prev, 1));
  }, []);

  const handleNextMonth = useCallback(() => {
    setViewMonth((prev) => addMonths(prev, 1));
  }, []);

  /* ── Time handlers ────────────────────────────────────────────────────────── */

  const applyTime = useCallback(
    (hour12: number, minute: number, period: "AM" | "PM") => {
      // In time-only mode nobody ever picks a day, so an empty value would
      // otherwise leave every control inert. Fall back to the wrapper's anchor
      // day; TimeField throws the date part away again on the way out.
      const base = selectedDate ?? (timeOnly ? TIME_ONLY_ANCHOR() : null);
      if (!base) return;
      const hour24 = to24Hour(hour12, period);
      const newDate = new Date(
        base.getFullYear(),
        base.getMonth(),
        base.getDate(),
        hour24,
        minute
      );
      emitValue(newDate);
      return newDate;
    },
    [selectedDate, emitValue, timeOnly]
  );

  const incrementHour = useCallback(() => {
    const next = editHour >= 12 ? 1 : editHour + 1;
    setEditHour(next);
    applyTime(next, editMinute, editPeriod);
  }, [editHour, editMinute, editPeriod, applyTime]);

  const decrementHour = useCallback(() => {
    const next = editHour <= 1 ? 12 : editHour - 1;
    setEditHour(next);
    applyTime(next, editMinute, editPeriod);
  }, [editHour, editMinute, editPeriod, applyTime]);

  const incrementMinute = useCallback(() => {
    const next = (editMinute + 1) % 60;
    setEditMinute(next);
    applyTime(editHour, next, editPeriod);
  }, [editHour, editMinute, editPeriod, applyTime]);

  const decrementMinute = useCallback(() => {
    const next = editMinute <= 0 ? 59 : editMinute - 1;
    setEditMinute(next);
    applyTime(editHour, next, editPeriod);
  }, [editHour, editMinute, editPeriod, applyTime]);

  const togglePeriod = useCallback(() => {
    const next = editPeriod === "AM" ? "PM" : "AM";
    setEditPeriod(next);
    applyTime(editHour, editMinute, next);
  }, [editHour, editMinute, editPeriod, applyTime]);

  // Raw string state so typing isn't clamped mid-keystroke
  const [rawHour, setRawHour] = useState(() => editHour.toString().padStart(2, "0"));
  const [rawMinute, setRawMinute] = useState(() => editMinute.toString().padStart(2, "0"));

  // Sync raw strings when editHour/editMinute change from arrows or external value
  useEffect(() => {
    setRawHour(editHour.toString().padStart(2, "0"));
  }, [editHour]);
  useEffect(() => {
    setRawMinute(editMinute.toString().padStart(2, "0"));
  }, [editMinute]);

  const handleHourInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value.replace(/\D/g, "").slice(0, 2);
      setRawHour(raw);
    },
    []
  );

  const handleMinuteInput = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value.replace(/\D/g, "").slice(0, 2);
      setRawMinute(raw);
    },
    []
  );

  /** Validate and apply the typed time when user clicks Done */
  const handleTimeDone = useCallback(() => {
    const h = parseInt(rawHour, 10);
    const m = parseInt(rawMinute, 10);
    if (isNaN(h) || h < 1 || h > 12) {
      setRawHour(editHour.toString().padStart(2, "0"));
      return;
    }
    if (isNaN(m) || m < 0 || m > 59) {
      setRawMinute(editMinute.toString().padStart(2, "0"));
      return;
    }
    if (!allowPast && !timeOnly && selectedDate) {
      const hour24 = to24Hour(h, editPeriod);
      const candidate = new Date(
        selectedDate.getFullYear(),
        selectedDate.getMonth(),
        selectedDate.getDate(),
        hour24,
        m,
      );
      if (minLeadMs > 0 && candidate.getTime() < Date.now() + minLeadMs) {
        setLeadError(
          `Posts must be scheduled at least ${leadPhrase(minLeadMinutes)} from now.`,
        );
        return;
      }
    }
    setLeadError(null);
    setEditHour(h);
    setEditMinute(m);
    const done = applyTime(h, m, editPeriod);
    if (commitOnDone && done) commitDate(done);
    closePicker();
  }, [rawHour, rawMinute, editHour, editMinute, editPeriod, applyTime, allowPast, timeOnly, selectedDate, closePicker, minLeadMs, minLeadMinutes, commitOnDone, commitDate]);

  /* ── Quick picks ──────────────────────────────────────────────────────────── */

  const quickPicks = useMemo(() => {
    const now = new Date();
    return [
      { label: "In 1 hour", date: addHours(now, 1) },
      { label: "In 3 hours", date: addHours(now, 3) },
      {
        label: "Tomorrow 9 AM",
        date: new Date(addDays(now, 1).setHours(9, 0, 0, 0)),
      },
      {
        label: "Tomorrow 6 PM",
        date: new Date(addDays(now, 1).setHours(18, 0, 0, 0)),
      },
    ];
  }, []);

  const handleQuickPick = useCallback(
    (date: Date) => {
      if (!allowPast && minLeadMs > 0 && date.getTime() < Date.now() + minLeadMs) {
        setLeadError(
          `Posts must be scheduled at least ${leadPhrase(minLeadMinutes)} from now.`,
        );
        return;
      }
      setLeadError(null);
      if (commitOnDone) commitDate(date);
      else emitValue(date);
      closePicker();
    },
    [emitValue, allowPast, minLeadMs, minLeadMinutes, closePicker, commitOnDone, commitDate]
  );

  /* ── Calendar grid ────────────────────────────────────────────────────────── */

  const calendarDays = useMemo(() => buildCalendarGrid(viewMonth), [viewMonth]);

  /* ── Display value ────────────────────────────────────────────────────────── */

  const displayText = useMemo(() => {
    if (!selectedDate) return "";
    if (timeOnly) return format(selectedDate, "h:mm a");
    if (dateOnly) return format(selectedDate, "MMM d, yyyy");
    return format(selectedDate, "MMM d, yyyy") + " at " + format(selectedDate, "h:mm a");
  }, [selectedDate, dateOnly, timeOnly]);

  /* ── Render ────────────────────────────────────────────────────────────────── */

  const isSmall = size === "sm";

  const popoverContent = isOpen
    ? createPortal(
        <AnimatePresence>
          <motion.div
            ref={popoverRef}
            id={popoverId}
            role="dialog"
            aria-label={
              timeOnly
                ? "Choose a time"
                : dateOnly
                  ? "Choose a date"
                  : "Choose a date and time"
            }
            // Focusable so a keyboard-opened popover can receive focus; the
            // portal renders at the end of <body>, so without this Tab would
            // skip straight past the calendar.
            tabIndex={-1}
            // The popover is portaled OUT of the trigger's DOM subtree, so
            // hover continuity has to be re-established here or the cursor
            // would "leave" the trigger the moment it entered the calendar.
            onPointerEnter={
              openOnHover
                ? (e) => {
                    if (e.pointerType === "mouse") clearHoverTimer();
                  }
                : undefined
            }
            // Touching anything in the calendar is a commitment — from here on
            // the popover stays until it is explicitly dismissed, so a stray
            // mouse-out between "pick a day" and "set the time" can't close it.
            onPointerDown={
              openOnHover
                ? () => {
                    pinnedRef.current = true;
                    clearHoverTimer();
                  }
                : undefined
            }
            onPointerLeave={
              openOnHover
                ? (e) => {
                    if (e.pointerType === "mouse") scheduleHoverClose();
                  }
                : undefined
            }
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.15 }}
            // No theme class is stamped here: the popover portals into
            // document.body, which INHERITS the `.light` / `.dark` class on
            // <html> like any other node (see the docblock at the top).
            className="fixed z-[9999] focus:outline-none"
            style={{
              top: popoverPos.top,
              left: popoverPos.left,
              width: popoverPos.width,
              minWidth: 320,
            }}
          >
            <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--surface-secondary)] shadow-[var(--shadow-overlay)] overflow-hidden">
              {/* View tabs */}
              {!dateOnly && !timeOnly && (
              <div className="flex border-b border-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={() => setView("calendar")}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-2 py-2.5 text-xs font-medium transition-colors",
                    view === "calendar"
                      ? "text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border-b-2 border-[var(--color-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <Calendar className="w-3.5 h-3.5" />
                  Date
                </button>
                <button
                  type="button"
                  onClick={() => setView("time")}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-2 py-2.5 text-xs font-medium transition-colors",
                    view === "time"
                      ? "text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border-b-2 border-[var(--color-primary)]"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  <Clock className="w-3.5 h-3.5" />
                  Time
                </button>
              </div>
              )}

              <div className="p-3">
                <AnimatePresence mode="wait">
                  {view === "calendar" ? (
                    <motion.div
                      key="calendar"
                      initial={{ opacity: 0, x: -10 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -10 }}
                      transition={{ duration: 0.12 }}
                    >
                      {/* Month navigation */}
                      <div className="flex items-center justify-between mb-3">
                        <button
                          type="button"
                          onClick={handlePrevMonth}
                          className={cn(
                            "p-1.5 rounded-lg transition-colors",
                            "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                          )}
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className={cn("text-sm font-semibold", "text-[var(--text-primary)]")}>
                          {format(viewMonth, "MMMM yyyy")}
                        </span>
                        <button
                          type="button"
                          onClick={handleNextMonth}
                          className={cn(
                            "p-1.5 rounded-lg transition-colors",
                            "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                          )}
                        >
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>

                      {/* Weekday headers — mirror the day-grid's `gap-0.5` so each
                          label sits over the column it describes. Before this fix
                          the header row had no gap, which subtly drifted the Sat
                          column right of its "Sat" label and made the calendar
                          feel like it started on the wrong weekday. */}
                      <div className="grid grid-cols-7 gap-0.5 mb-1">
                        {WEEKDAYS.map((day) => (
                          <div
                            key={day}
                            className={cn("text-center text-[10px] font-medium py-1", "text-[var(--text-faint)]")}
                          >
                            {day}
                          </div>
                        ))}
                      </div>

                      {/* Days grid — same column gap as the header row above so the
                          weekday labels align with the day cells they describe. */}
                      <div className="grid grid-cols-7 gap-0.5">
                        {calendarDays.map((day) => {
                          // Day-level checks use the calendar-grid helpers so the
                          // "today" highlight, "past" dim, and min/max clamping all
                          // compare LOCAL Y/M/D instead of mutating a `Date` via
                          // `setHours(0,0,0,0)` (which previously made the predicate
                          // fragile to UTC-parsed inputs).
                          const now = new Date();
                          const inCurrentMonth = isSameMonth(day, viewMonth);
                          const isSelected = selectedDate ? isSameDay(day, selectedDate) : false;
                          const isDayToday = isTodayCell(day, now);
                          const isPast = allowPast ? false : isPastDay(day, now);
                          const isBeforeMin = minDate ? isBeforeDay(day, minDate) : false;
                          const isFuture = maxDate ? isAfterDay(day, maxDate) : false;
                          const isDisabled = isPast || isBeforeMin || isFuture || !inCurrentMonth;

                          return (
                            <button
                              key={day.toISOString()}
                              type="button"
                              disabled={isDisabled}
                              onClick={() => handleDayClick(day)}
                              className={cn(
                                "relative w-full aspect-square flex items-center justify-center rounded-lg text-xs transition-all",
                                !inCurrentMonth && ("text-[var(--text-faint)] cursor-default"),
                                inCurrentMonth && (isPast || isBeforeMin || isFuture) && ("text-[var(--text-faint)] cursor-not-allowed"),
                                inCurrentMonth && !isSelected && !isPast && !isBeforeMin && !isFuture && ("text-[var(--text-body)] hover:bg-[var(--surface-hover)]"),
                                isSelected && "bg-[var(--color-primary)] text-[var(--color-primary-foreground)] font-semibold shadow-lg shadow-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]",
                                isDayToday && !isSelected && !isPast && ("text-[var(--color-primary)] font-semibold"),
                              )}
                            >
                              {format(day, "d")}
                              {isDayToday && !isSelected && (
                                <span className={cn("absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full", "bg-[var(--color-primary)]")} />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </motion.div>
                  ) : (
                    <motion.div
                      key="time"
                      initial={{ opacity: 0, x: 10 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: 10 }}
                      transition={{ duration: 0.12 }}
                    >
                      {/* Selected date label — never in time-only mode, where
                          the date part is a private anchor, not a value. */}
                      {selectedDate && !timeOnly && (
                        <div className="text-center mb-4">
                          <p className={cn("text-xs", "text-[var(--text-muted)]")}>
                            {format(selectedDate, "EEEE, MMMM d, yyyy")}
                          </p>
                        </div>
                      )}

                      {/* Time display with controls */}
                      <div className="flex items-center justify-center gap-2 mb-4">
                        {/* Hour */}
                        <div className="flex flex-col items-center gap-1">
                          <button
                            type="button"
                            onClick={incrementHour}
                            aria-label="Hour up"
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                                "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                            )}
                          >
                            <ChevronUp className="w-5 h-5" />
                          </button>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={rawHour}
                            onChange={handleHourInput}
                            className={cn(
                              "w-14 h-14 text-center text-2xl font-bold rounded-xl focus:outline-none focus:border-[var(--input-focus-border)] focus:ring-1 focus:ring-[var(--input-focus-border)]",
                                "bg-[var(--surface-hover)] border border-[var(--border-hairline)] text-[var(--text-primary)]"
                            )}
                          />
                          <button
                            type="button"
                            onClick={decrementHour}
                            aria-label="Hour down"
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                                "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                            )}
                          >
                            <ChevronDown className="w-5 h-5" />
                          </button>
                        </div>

                        <span className={cn("text-2xl font-bold mt-0.5", "text-[var(--text-faint)]")}>:</span>

                        {/* Minute */}
                        <div className="flex flex-col items-center gap-1">
                          <button
                            type="button"
                            onClick={incrementMinute}
                            aria-label="Minute up"
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                                "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                            )}
                          >
                            <ChevronUp className="w-5 h-5" />
                          </button>
                          <input
                            type="text"
                            inputMode="numeric"
                            value={rawMinute}
                            onChange={handleMinuteInput}
                            className={cn(
                              "w-14 h-14 text-center text-2xl font-bold rounded-xl focus:outline-none focus:border-[var(--input-focus-border)] focus:ring-1 focus:ring-[var(--input-focus-border)]",
                                "bg-[var(--surface-hover)] border border-[var(--border-hairline)] text-[var(--text-primary)]"
                            )}
                          />
                          <button
                            type="button"
                            onClick={decrementMinute}
                            aria-label="Minute down"
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                                "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                            )}
                          >
                            <ChevronDown className="w-5 h-5" />
                          </button>
                        </div>

                        {/* AM/PM toggle */}
                        <div className="flex flex-col items-center gap-1 ml-2">
                          <button
                            type="button"
                            onClick={togglePeriod}
                            className={cn(
                              "px-3 py-2 rounded-lg text-sm font-semibold transition-all",
                              editPeriod === "AM"
                                ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                                :
                                  "bg-[var(--surface-hover)] text-[var(--text-faint)] border border-[var(--border-hairline)] hover:text-[var(--text-muted)]"
                            )}
                          >
                            AM
                          </button>
                          <button
                            type="button"
                            onClick={togglePeriod}
                            className={cn(
                              "px-3 py-2 rounded-lg text-sm font-semibold transition-all",
                              editPeriod === "PM"
                                ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                                :
                                  "bg-[var(--surface-hover)] text-[var(--text-faint)] border border-[var(--border-hairline)] hover:text-[var(--text-muted)]"
                            )}
                          >
                            PM
                          </button>
                        </div>
                      </div>

                      {/* Done button — validates and applies typed time */}
                      <button
                        type="button"
                        onClick={handleTimeDone}
                        className="w-full py-2.5 rounded-xl bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-foreground)] text-sm font-medium transition-colors"
                      >
                        Done
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Quick picks */}
                {!dateOnly && !timeOnly && (
                <div className={cn("mt-3 pt-3 border-t", "border-[var(--border-hairline)]")}>
                  <p className={cn("text-[10px] font-medium uppercase tracking-wider mb-2", "text-[var(--text-faint)]")}>
                    Quick pick
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {quickPicks.map((qp) => {
                      const isDisabled = minDate ? isBefore(qp.date, minDate) : false;
                      return (
                        <button
                          key={qp.label}
                          type="button"
                          disabled={isDisabled}
                          onClick={() => handleQuickPick(qp.date)}
                          className={cn(
                            "px-2.5 py-1.5 rounded-lg text-xs transition-all text-left",
                            isDisabled
                              ? "text-[var(--text-faint)] cursor-not-allowed"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                          )}
                        >
                          {qp.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                )}

                {/* The min-lead refusal, said where the refusal happened.
                    `role="alert"` so it is announced, not just drawn — this is
                    the only feedback for a rejected time. */}
                {leadError && (
                  <p
                    role="alert"
                    data-testid="datetime-lead-error"
                    className={cn(
                      "mt-3 rounded-lg px-2.5 py-2 text-xs",
                      "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]",
                      "text-[var(--color-danger)]",
                      "border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)]",
                    )}
                  >
                    {leadError}
                  </p>
                )}
              </div>
            </div>
          </motion.div>
        </AnimatePresence>,
        document.body
      )
    : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={handleTriggerClick}
        // Hover-open is gated on a MOUSE pointer. On touch, `pointerenter`
        // fires immediately before `click`; without the guard a tap would open
        // the popover and the click would toggle it straight back shut.
        onPointerEnter={
          openOnHover
            ? (e) => {
                if (disabled) return;
                if (e.pointerType === "mouse") scheduleHoverOpen();
              }
            : undefined
        }
        onPointerLeave={
          openOnHover
            ? (e) => {
                if (e.pointerType === "mouse") scheduleHoverClose();
              }
            : undefined
        }
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? popoverId : undefined}
        aria-label={triggerAriaLabel}
        className={cn(
          triggerVariant === "bare"
            ? "text-left transition-all"
            : [
                "flex items-center gap-2 text-left transition-all rounded-xl border",
                // The app's own token-driven input surface, in BOTH themes.
                "glass-input",
                isSmall ? "h-9 px-2 text-xs" : "h-12 px-4 text-sm",
                !displayText && ("text-[var(--text-faint)]"),
                displayText && "text-[var(--input-text)]",
              ],
          disabled && "opacity-50 cursor-not-allowed",
          className
        )}
      >
        {triggerContent ?? (
          <>
            {timeOnly ? (
              <Clock className={cn("shrink-0", "text-[var(--text-muted)]", isSmall ? "w-3 h-3" : "w-4 h-4")} />
            ) : (
              <Calendar className={cn("shrink-0", "text-[var(--text-muted)]", isSmall ? "w-3 h-3" : "w-4 h-4")} />
            )}
            <span className="flex-1 truncate">
              {displayText || placeholder}
            </span>
          </>
        )}
      </button>

      {popoverContent}
    </>
  );
}
