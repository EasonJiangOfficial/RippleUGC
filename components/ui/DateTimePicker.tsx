"use client";

import React, { useState, useRef, useEffect, useCallback, useMemo } from "react";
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
import { useToast } from "@/lib/toast-context";
import { useTheme } from "@/lib/theme-context";
import {
  buildCalendarGrid,
  isAfterDay,
  isBeforeDay,
  isPastDay,
  isTodayCell,
  parseDatetimeLocal,
} from "@/lib/calendar-grid";

// Default lead is 0 (any future time accepted). Callers pass `minLeadMinutes`
// to enforce a buffer — e.g., the post planner sets this to 5 when warmup is
// enabled (warmup runs before publish), or 0 when it's disabled.
const DEFAULT_MIN_LEAD_MINUTES = 0;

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
  /**
   * Optional explicit theme override. When omitted (the common case) the
   * picker follows the app's live theme from `useTheme()`, so the portaled
   * popover adapts to dark/light mode like every other overlay. Pass an
   * explicit value only when the trigger lives on a surface whose theme is
   * intentionally decoupled from the app theme.
   */
  readonly theme?: "dark" | "light";
  readonly dateOnly?: boolean;
  readonly allowPast?: boolean;
  /**
   * Minimum minutes ahead of "now" the user is allowed to schedule.
   * Defaults to 0 — any future time is accepted. Pass 5 when warmup
   * is enabled (so pre-post warmup has time to run), 0 otherwise.
   */
  readonly minLeadMinutes?: number;
}

type View = "calendar" | "time";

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
  theme,
  dateOnly = false,
  allowPast = false,
  minLeadMinutes = DEFAULT_MIN_LEAD_MINUTES,
}: DateTimePickerProps) {
  const minLeadMs = Math.max(0, minLeadMinutes) * 60 * 1000;
  // Follow the app's live theme unless the caller passed an explicit override.
  // The popover is portaled to document.body, so it can't inherit the trigger's
  // surrounding theme via CSS — it must be told which mode to render.
  const { theme: appTheme } = useTheme();
  const effectiveTheme = theme ?? appTheme;
  const isLight = effectiveTheme === "light";
  const toast = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const [view, setView] = useState<View>("calendar");
  const [viewMonth, setViewMonth] = useState(() => {
    const parsed = parseDatetimeLocal(value);
    return parsed ?? new Date();
  });

  // Time editing state
  const selectedDate = useMemo(() => parseDatetimeLocal(value), [value]);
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

  // Calculate popover position
  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const popoverHeight = 420;
    const spaceBelow = window.innerHeight - rect.bottom;
    const showAbove = spaceBelow < popoverHeight && rect.top > popoverHeight;

    // Cap the popover width at 380px so it stays the compact original
    // size even when the trigger is inside a very wide container (e.g.
    // the new max-w-6xl PlannerSlideout). Without the cap, the calendar
    // grid stretches across the full slideout and Sun/Mon/Tue end up
    // hundreds of pixels apart.
    const triggerWidth = Math.max(rect.width, 320);
    const cappedWidth = Math.min(triggerWidth, 380);
    setPopoverPos({
      top: showAbove ? rect.top - popoverHeight - 4 : rect.bottom + 4,
      left: rect.left,
      width: cappedWidth,
    });
  }, []);

  useEffect(() => {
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
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  // Reset view to calendar when opening (not when value changes)
  const prevOpen = useRef(false);
  useEffect(() => {
    if (isOpen && !prevOpen.current) {
      setView("calendar");
      const parsed = parseDatetimeLocal(value);
      if (parsed) setViewMonth(parsed);
    }
    prevOpen.current = isOpen;
  }, [isOpen, value]);

  /* ── Emit value ───────────────────────────────────────────────────────────── */

  const emitValue = useCallback(
    (date: Date) => {
      const clamped = clampDate(date, minDate);
      onChange(toDatetimeLocal(clamped));
    },
    [onChange, minDate]
  );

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
        setIsOpen(false);
      } else {
        setView("time");
      }
    },
    [selectedDate, editHour, editMinute, editPeriod, emitValue, dateOnly]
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
      if (!selectedDate) return;
      const hour24 = to24Hour(hour12, period);
      const newDate = new Date(
        selectedDate.getFullYear(),
        selectedDate.getMonth(),
        selectedDate.getDate(),
        hour24,
        minute
      );
      emitValue(newDate);
    },
    [selectedDate, emitValue]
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
    if (!allowPast && selectedDate) {
      const hour24 = to24Hour(h, editPeriod);
      const candidate = new Date(
        selectedDate.getFullYear(),
        selectedDate.getMonth(),
        selectedDate.getDate(),
        hour24,
        m,
      );
      if (minLeadMs > 0 && candidate.getTime() < Date.now() + minLeadMs) {
        toast.error(
          `Posts must be scheduled at least ${minLeadMinutes} minutes from now.`,
        );
        return;
      }
    }
    setEditHour(h);
    setEditMinute(m);
    applyTime(h, m, editPeriod);
    setIsOpen(false);
  }, [rawHour, rawMinute, editHour, editMinute, editPeriod, applyTime, allowPast, selectedDate, toast]);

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
        toast.error(
          `Posts must be scheduled at least ${minLeadMinutes} minutes from now.`,
        );
        return;
      }
      emitValue(date);
      setIsOpen(false);
    },
    [emitValue, allowPast, toast, minLeadMs, minLeadMinutes]
  );

  /* ── Calendar grid ────────────────────────────────────────────────────────── */

  const calendarDays = useMemo(() => buildCalendarGrid(viewMonth), [viewMonth]);

  /* ── Display value ────────────────────────────────────────────────────────── */

  const displayText = useMemo(() => {
    if (!selectedDate) return "";
    if (dateOnly) return format(selectedDate, "MMM d, yyyy");
    return format(selectedDate, "MMM d, yyyy") + " at " + format(selectedDate, "h:mm a");
  }, [selectedDate, dateOnly]);

  /* ── Render ────────────────────────────────────────────────────────────────── */

  const isSmall = size === "sm";

  const popoverContent = isOpen
    ? createPortal(
        <AnimatePresence>
          <motion.div
            ref={popoverRef}
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.15 }}
            className="fixed z-[9999]"
            style={{
              top: popoverPos.top,
              left: popoverPos.left,
              width: popoverPos.width,
              minWidth: 320,
            }}
          >
            <div className={cn(
              "rounded-2xl border backdrop-blur-xl shadow-2xl overflow-hidden",
              isLight
                ? "border-gray-200 bg-white/95 shadow-black/10"
                : "border-white/10 bg-gray-900/95 shadow-black/40"
            )}>
              {/* View tabs */}
              {!dateOnly && (
              <div className={cn("flex border-b", isLight ? "border-gray-200" : "border-white/10")}>
                <button
                  type="button"
                  onClick={() => setView("calendar")}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-2 py-2.5 text-xs font-medium transition-colors",
                    view === "calendar"
                      ? "text-blue-500 bg-blue-500/10 border-b-2 border-blue-500"
                      : isLight ? "text-gray-400 hover:text-gray-600" : "text-white/50 hover:text-white/70"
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
                      ? "text-blue-500 bg-blue-500/10 border-b-2 border-blue-500"
                      : isLight ? "text-gray-400 hover:text-gray-600" : "text-white/50 hover:text-white/70"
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
                            isLight ? "text-gray-400 hover:text-gray-700 hover:bg-gray-100" : "text-white/50 hover:text-white hover:bg-white/10"
                          )}
                        >
                          <ChevronLeft className="w-4 h-4" />
                        </button>
                        <span className={cn("text-sm font-semibold", isLight ? "text-gray-900" : "text-white")}>
                          {format(viewMonth, "MMMM yyyy")}
                        </span>
                        <button
                          type="button"
                          onClick={handleNextMonth}
                          className={cn(
                            "p-1.5 rounded-lg transition-colors",
                            isLight ? "text-gray-400 hover:text-gray-700 hover:bg-gray-100" : "text-white/50 hover:text-white hover:bg-white/10"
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
                            className={cn("text-center text-[10px] font-medium py-1", isLight ? "text-gray-400" : "text-white/30")}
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
                                !inCurrentMonth && (isLight ? "text-gray-300 cursor-default" : "text-white/15 cursor-default"),
                                inCurrentMonth && (isPast || isBeforeMin || isFuture) && (isLight ? "text-gray-300 cursor-not-allowed" : "text-white/15 cursor-not-allowed"),
                                inCurrentMonth && !isSelected && !isPast && !isBeforeMin && !isFuture && (isLight ? "text-gray-700 hover:bg-gray-100" : "text-white hover:bg-white/10"),
                                isSelected && "bg-blue-500 text-white font-semibold shadow-lg shadow-blue-500/30",
                                isDayToday && !isSelected && !isPast && (isLight ? "text-blue-600 font-semibold" : "text-blue-400 font-semibold"),
                              )}
                            >
                              {format(day, "d")}
                              {isDayToday && !isSelected && (
                                <span className={cn("absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full", isLight ? "bg-blue-600" : "bg-blue-400")} />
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
                      {/* Selected date label */}
                      {selectedDate && (
                        <div className="text-center mb-4">
                          <p className={cn("text-xs", isLight ? "text-gray-500" : "text-white/40")}>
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
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                              isLight
                                ? "text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                                : "text-white/40 hover:text-white hover:bg-white/10"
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
                              "w-14 h-14 text-center text-2xl font-bold rounded-xl focus:outline-none focus:border-blue-500/50 focus:ring-1 focus:ring-blue-500/30",
                              isLight
                                ? "bg-gray-100 border border-gray-200 text-gray-900"
                                : "bg-white/5 border border-white/10 text-white"
                            )}
                          />
                          <button
                            type="button"
                            onClick={decrementHour}
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                              isLight
                                ? "text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                                : "text-white/40 hover:text-white hover:bg-white/10"
                            )}
                          >
                            <ChevronDown className="w-5 h-5" />
                          </button>
                        </div>

                        <span className={cn("text-2xl font-bold mt-0.5", isLight ? "text-gray-300" : "text-white/30")}>:</span>

                        {/* Minute */}
                        <div className="flex flex-col items-center gap-1">
                          <button
                            type="button"
                            onClick={incrementMinute}
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                              isLight
                                ? "text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                                : "text-white/40 hover:text-white hover:bg-white/10"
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
                              "w-14 h-14 text-center text-2xl font-bold rounded-xl focus:outline-none focus:border-blue-500/50 focus:ring-1 focus:ring-blue-500/30",
                              isLight
                                ? "bg-gray-100 border border-gray-200 text-gray-900"
                                : "bg-white/5 border border-white/10 text-white"
                            )}
                          />
                          <button
                            type="button"
                            onClick={decrementMinute}
                            className={cn(
                              "p-1.5 rounded-lg transition-colors",
                              isLight
                                ? "text-gray-400 hover:text-gray-700 hover:bg-gray-100"
                                : "text-white/40 hover:text-white hover:bg-white/10"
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
                                ? "bg-blue-500/20 text-blue-400 border border-blue-500/30"
                                : isLight
                                  ? "bg-gray-100 text-gray-400 border border-gray-200 hover:text-gray-600"
                                  : "bg-white/5 text-white/30 border border-white/10 hover:text-white/50"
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
                                ? "bg-blue-500/20 text-blue-400 border border-blue-500/30"
                                : isLight
                                  ? "bg-gray-100 text-gray-400 border border-gray-200 hover:text-gray-600"
                                  : "bg-white/5 text-white/30 border border-white/10 hover:text-white/50"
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
                        className="w-full py-2.5 rounded-xl bg-blue-500 hover:bg-blue-600 text-white text-sm font-medium transition-colors"
                      >
                        Done
                      </button>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Quick picks */}
                {!dateOnly && (
                <div className={cn("mt-3 pt-3 border-t", isLight ? "border-gray-200" : "border-white/10")}>
                  <p className={cn("text-[10px] font-medium uppercase tracking-wider mb-2", isLight ? "text-gray-400" : "text-white/30")}>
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
                              ? isLight ? "text-gray-300 cursor-not-allowed" : "text-white/10 cursor-not-allowed"
                              : isLight ? "text-gray-500 hover:text-gray-800 hover:bg-gray-100" : "text-white/50 hover:text-white hover:bg-white/10"
                          )}
                        >
                          {qp.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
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
        onClick={() => setIsOpen((prev) => !prev)}
        className={cn(
          "flex items-center gap-2 text-left transition-all rounded-xl border",
          isLight
            ? "bg-white border-gray-200 hover:border-gray-300 shadow-sm"
            : "glass-input",
          isSmall
            ? "h-9 px-2 text-xs"
            : "h-12 px-4 text-sm",
          disabled && "opacity-50 cursor-not-allowed",
          !displayText && (isLight ? "text-gray-400" : "text-white/30"),
          displayText && (isLight ? "text-gray-800" : "text-white"),
          className
        )}
      >
        <Calendar className={cn("shrink-0", isLight ? "text-gray-400" : "text-white/40", isSmall ? "w-3 h-3" : "w-4 h-4")} />
        <span className="flex-1 truncate">
          {displayText || placeholder}
        </span>
      </button>

      {popoverContent}
    </>
  );
}
