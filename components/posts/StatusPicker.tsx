"use client";

/**
 * StatusPicker — Notion-style dropdown that drives the planner row's
 * creative-phase selection. (Component name retained for legacy import
 * sites; it used to drive PostStatus.)
 *
 * Visual model:
 *   ┌─ Trigger (the row's phase pill — child renders it) ──────────────────┐
 *   │ click → portal-rendered dropdown:                                    │
 *   │                                                                      │
 *   │   ┌──────────────────────────────────────┐                           │
 *   │   │ CURRENT: [Filming]                   │                           │
 *   │   │ ───────────────────────────────────  │                           │
 *   │   │   [Not started]                      │                           │
 *   │   │   [Filming]   ← current (disabled)   │                           │
 *   │   │   [Editing]                          │                           │
 *   │   │   [Feedback]                         │                           │
 *   │   │   [Posted]                           │                           │
 *   │   └──────────────────────────────────────┘                           │
 *   └──────────────────────────────────────────────────────────────────────┘
 *
 * Behaviour: portal-rendered, position:fixed, closes on outside-click +
 * Escape. Arrow keys cycle through ENABLED options; Enter selects. There
 * is NO transition matrix — any phase can be selected from any other.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  type CreativePhase,
} from "@/lib/planner/creative-phase";
import { PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import {
  buildPickerOptions,
  flattenEnabledOptions,
  nextEnabledIndex,
} from "@/lib/planner/creative-phase-picker";
import {
  computePopoverPlacement,
  type PopoverPosition,
} from "@/lib/popover-placement";

export interface StatusPickerProps {
  readonly current: CreativePhase;
  readonly children: React.ReactNode;
  readonly onSelect: (next: CreativePhase) => void;
  readonly disabled?: boolean;
}

// Matches the menu's `w-60` class below. Width is fixed by that class, so
// unlike height it needs no DOM measurement.
const MENU_WIDTH = 240;
// Only a fallback for the first frame, before `menuRef` has a rendered
// height to measure — never the placement source of truth (that was the
// bug: a hardcoded estimate standing in for the real height forever).
const MENU_HEIGHT_FALLBACK = 280;

// Same values as `DateTimePicker`'s `openOnHover` — the two pickers share the
// feel deliberately (owner, 2026-08-02: "same with [the phase pill], it
// should show all the options too" — hover was the request for BOTH cells).
/** Hover-open feel: slow enough not to fire while scanning a list of rows. */
const HOVER_OPEN_DELAY_MS = 140;
/** Grace period to cross the gap between trigger and portaled menu. */
const HOVER_CLOSE_DELAY_MS = 220;

function PhasePill({
  phase,
  dimmed,
}: {
  readonly phase: CreativePhase;
  readonly dimmed: boolean;
}) {
  const pill = PHASE_PILL_STYLES[phase];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium ${pill.className} ${dimmed ? "opacity-40" : ""}`}
    >
      {pill.label}
    </span>
  );
}

export function StatusPicker({
  current,
  children,
  onSelect,
  disabled = false,
}: StatusPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPosition>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPortalTarget(typeof document !== "undefined" ? document.body : null);
  }, []);

  /**
   * Hover-open state, mirroring `DateTimePicker`'s `openOnHover` machinery
   * (see that file's doc comment for the full rationale). `pinnedRef` is set
   * true once a click/Enter/Space COMMITS the menu open — a pinned menu
   * ignores mouse-out entirely, so drifting the cursor while reading the
   * options can't yank it shut.
   */
  const pinnedRef = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimer.current !== null) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
  }, []);

  /** Single close path — always drops the pin, so the next hover behaves. */
  const closeMenu = useCallback(() => {
    clearHoverTimer();
    pinnedRef.current = false;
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
      // Never steal an in-progress keyboard interaction: if focus is inside
      // the menu or still on the trigger, the mouse leaving isn't a dismissal.
      const active =
        typeof document !== "undefined" ? document.activeElement : null;
      if (
        active &&
        (menuRef.current?.contains(active) || triggerRef.current?.contains(active))
      ) {
        return;
      }
      setIsOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearHoverTimer]);

  const options = useMemo(() => buildPickerOptions(current), [current]);
  const enabledPhases = useMemo(() => flattenEnabledOptions(options), [options]);

  const [focusIdx, setFocusIdx] = useState<number>(-1);

  useEffect(() => {
    if (isOpen) setFocusIdx(-1);
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      // Measure the menu's ACTUAL rendered height — it's already in the DOM
      // by the time this layout effect runs (same commit as the trigger).
      // `offsetHeight`, NOT `getBoundingClientRect().height`: the menu opens
      // with framer-motion's `initial={{ scale: 0.98 }}`, already applied at
      // this first paint, and a rect's height includes that transform —
      // undercounting the settled height by ~2% and placing the panel just
      // far enough into the trigger to reproduce the exact bug being fixed.
      // `offsetHeight` is the untransformed layout box, immune to it.
      const menuHeight = menuRef.current?.offsetHeight || MENU_HEIGHT_FALLBACK;
      setPos(
        computePopoverPlacement(
          rect,
          { width: MENU_WIDTH, height: menuHeight },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (menuRef.current?.contains(t)) return;
      if (triggerRef.current?.contains(t)) return;
      closeMenu();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [isOpen, closeMenu]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      // A hover-opened menu is a PREVIEW, not a deliberate open — it must not
      // capture Arrow/Enter, or a pointer merely resting over the pill for
      // 140ms lets stray keystrokes typed anywhere on the page (e.g. in an
      // unrelated text field) silently commit a phase change. Only a
      // PINNED (click, or Enter/Space on the trigger) menu gets keyboard
      // nav. Read via ref, not state, so this listener doesn't need to be
      // torn down/re-added on pin.
      if (e.key === "Escape") {
        // Unpinned: the user never asked for this menu, so Escape wasn't
        // aimed at it either — just close the preview and let the key keep
        // travelling (no preventDefault, no focus move) to whatever it was
        // actually meant for.
        if (!pinnedRef.current) {
          closeMenu();
          return;
        }
        e.preventDefault();
        closeMenu();
        triggerRef.current?.focus();
        return;
      }
      if (!pinnedRef.current) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusIdx((i) => nextEnabledIndex(i, 1, enabledPhases.length));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIdx((i) => nextEnabledIndex(i, -1, enabledPhases.length));
        return;
      }
      if (e.key === "Enter") {
        if (focusIdx < 0 || focusIdx >= enabledPhases.length) return;
        e.preventDefault();
        const choice = enabledPhases[focusIdx];
        closeMenu();
        onSelect(choice);
        return;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, focusIdx, enabledPhases, onSelect, closeMenu]);

  const handleTriggerClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    clearHoverTimer();
    // A hover-opened (unpinned) menu gets PINNED by a click rather than
    // toggled shut — the same "commit" semantics as DateTimePicker's
    // `openOnHover`. Only a click while already pinned closes it.
    if (pinnedRef.current) {
      pinnedRef.current = false;
      setIsOpen(false);
      return;
    }
    pinnedRef.current = true;
    setIsOpen(true);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.stopPropagation();
    }
  };

  const handleOptionClick = (phase: CreativePhase, enabled: boolean) => {
    if (!enabled) return;
    closeMenu();
    onSelect(phase);
  };

  const menuId = `phase-picker-menu-${current}`;
  const activePhaseId =
    focusIdx >= 0 && focusIdx < enabledPhases.length
      ? `phase-picker-opt-${enabledPhases[focusIdx]}`
      : undefined;

  const currentPill = PHASE_PILL_STYLES[current];

  const menuContent = isOpen ? (
    <AnimatePresence>
      <motion.div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label="Change creative phase"
        aria-activedescendant={activePhaseId}
        tabIndex={-1}
        initial={{ opacity: 0, y: -4, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -4, scale: 0.98 }}
        transition={{ duration: 0.12, ease: "easeOut" }}
        className="fixed z-[9999] w-60 surface-card border border-themed rounded-xl shadow-2xl overflow-hidden text-themed"
        style={{ top: pos.top, left: pos.left }}
        onClick={(e) => e.stopPropagation()}
        // The menu is portaled OUT of the trigger's DOM subtree, so hover
        // continuity has to be re-established here — otherwise the cursor
        // "leaves" the trigger the instant it enters the menu below it.
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") clearHoverTimer();
        }}
        // Touching the menu is a commitment, same as DateTimePicker's
        // calendar — a stray mouse-out mid-selection can't close it.
        onPointerDown={() => {
          pinnedRef.current = true;
          clearHoverTimer();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") scheduleHoverClose();
        }}
      >
        <div className="px-3 py-2 border-b border-themed/60 bg-black/[0.02] dark:bg-white/[0.03]">
          <div className="text-[10px] uppercase tracking-wider text-themed-dim mb-1">
            Current
          </div>
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${currentPill.className} ring-1 ring-inset ring-current/20`}
          >
            {currentPill.label}
          </span>
        </div>

        <div className="py-1 max-h-72 overflow-y-auto">
          <div role="group" aria-label="Phases" className="px-1 py-1">
            {options.map((opt) => {
              const flatIdx = enabledPhases.indexOf(opt.phase);
              const isFocused = flatIdx >= 0 && flatIdx === focusIdx;
              const optId = `phase-picker-opt-${opt.phase}`;
              return (
                <button
                  key={opt.phase}
                  id={optId}
                  type="button"
                  role="menuitem"
                  aria-disabled={!opt.enabled}
                  disabled={!opt.enabled}
                  tabIndex={-1}
                  title={opt.disabledReason}
                  onClick={() => handleOptionClick(opt.phase, opt.enabled)}
                  onMouseEnter={() => {
                    if (opt.enabled && flatIdx >= 0) setFocusIdx(flatIdx);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${
                    opt.enabled
                      ? isFocused
                        ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                        : "hover:bg-black/[0.04] dark:hover:bg-white/[0.04]"
                      : "cursor-not-allowed"
                  }`}
                >
                  <PhasePill phase={opt.phase} dimmed={!opt.enabled} />
                  {opt.current && (
                    <span className="text-[10px] text-themed-dim">current</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
        // Hover-open, matching the date cell (owner, 2026-08-02: "same with
        // [the phase pill]... it show all the options too"). Gated on a MOUSE
        // pointer — on touch, `pointerenter` fires immediately before `click`,
        // so without the guard a tap would open the menu and the click would
        // toggle it straight back shut.
        onPointerEnter={(e) => {
          if (disabled) return;
          if (e.pointerType === "mouse") scheduleHoverOpen();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") scheduleHoverClose();
        }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        // Without this the accessible name is just the pill text ("Filming"),
        // which announces as a state, not as something you can change. The
        // pill's whole problem was that it looked (and read) inert.
        aria-label={`Change creative phase, currently ${currentPill.label}`}
        disabled={disabled}
        // `group/phase` is the hook the trigger CHILD uses to render its hover
        // affordance (ring + chevron) — see PostPlannerTable's phase pill.
        // Named group so it can't collide with the row's own `group`.
        data-phase-trigger={disabled ? "disabled" : "enabled"}
        // The background shift lives on the TRIGGER, not the pill: the pill
        // already owns a `bg-*` class per phase, and a second background
        // utility on the same element is a specificity coin-toss. A padded
        // trigger with a negative margin gives a hover "well" around the pill
        // and costs zero layout.
        className="group/phase inline-flex items-center text-left rounded-lg -mx-1 -my-0.5 px-1 py-0.5 transition-colors cursor-pointer hover:bg-black/[0.05] focus-visible:bg-black/[0.05] dark:hover:bg-white/[0.07] dark:focus-visible:bg-white/[0.07] focus:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] disabled:cursor-default disabled:hover:bg-transparent dark:disabled:hover:bg-transparent"
      >
        {children}
      </button>
      {menuContent && portalTarget ? createPortal(menuContent, portalTarget) : null}
    </>
  );
}
