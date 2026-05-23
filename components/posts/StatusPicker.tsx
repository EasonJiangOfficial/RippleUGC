"use client";

/**
 * StatusPicker — Notion-style grouped status dropdown for the planner table.
 *
 * Visual model:
 *   ┌─ Trigger (the row's status pill — child renders it) ─────────────────┐
 *   │ click → portal-rendered dropdown:                                    │
 *   │                                                                      │
 *   │   ┌──────────────────────────────────────┐                           │
 *   │   │ CURRENT: [In review]   <highlighted> │                           │
 *   │   │ ───────────────────────────────────  │                           │
 *   │   │ To-do                                │                           │
 *   │   │   [In review]                        │                           │
 *   │   │ In progress                          │                           │
 *   │   │   [Scheduled]   [Posting *disabled*] │                           │
 *   │   │ Complete                             │                           │
 *   │   │   [Published]   [Partial]            │   ← greyed (worker-only)  │
 *   │   │ Failed / cancelled                   │                           │
 *   │   │   [Failed]   [Rejected]   [Cancelled]│                           │
 *   │   └──────────────────────────────────────┘                           │
 *   └──────────────────────────────────────────────────────────────────────┘
 *
 * Behavior:
 *   - Portal-rendered + position:fixed so table scroll doesn't drag it.
 *   - Closes on outside-click, Escape.
 *   - Arrow keys cycle through ENABLED options only; Enter selects; Esc cancels.
 *   - Disabled options stay visible but greyed — they convey the full
 *     status space to the user. Tooltip explains why on hover (title attr).
 *
 * The picker is dumb about transitions — it just renders what
 * `buildPickerOptions(current)` returns and emits `onSelect(status)` for
 * an enabled click. Mutation (PATCH / optimistic rollback) lives in the
 * parent (PostPlannerTable).
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  STATUS_PILL_STYLES,
  type PostStatus,
} from "@/lib/planner/grouping";
import {
  buildPickerOptions,
  flattenEnabledOptions,
  nextEnabledIndex,
} from "@/lib/planner/status-picker";

// ─── Props ─────────────────────────────────────────────────────────────────

export interface StatusPickerProps {
  /** The post's current status — drives which options are enabled. */
  readonly current: PostStatus;
  /** Trigger element — the row's status pill in production. */
  readonly children: React.ReactNode;
  /**
   * Called when the user picks a NEW status. Never fires for the current
   * status (no-op) or for disabled options.
   */
  readonly onSelect: (next: PostStatus) => void;
  /**
   * Disable opening entirely (e.g. while a previous mutation is in
   * flight). The trigger still renders but click is a no-op.
   */
  readonly disabled?: boolean;
}

// ─── Position calc ─────────────────────────────────────────────────────────

interface PickerPosition {
  readonly top: number;
  readonly left: number;
}

function computePosition(triggerRect: DOMRect): PickerPosition {
  // Anchor below-left of the trigger, matching Notion. We clamp to the
  // viewport so the menu never disappears off-screen on narrow viewports.
  const PICKER_WIDTH = 240;
  const PICKER_HEIGHT_ESTIMATE = 320;
  const GUTTER = 8;

  const viewportW = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportH = typeof window === "undefined" ? 768 : window.innerHeight;

  let left = triggerRect.left;
  if (left + PICKER_WIDTH + GUTTER > viewportW) {
    left = Math.max(GUTTER, viewportW - PICKER_WIDTH - GUTTER);
  }

  let top = triggerRect.bottom + 4;
  if (top + PICKER_HEIGHT_ESTIMATE + GUTTER > viewportH) {
    // Flip above the trigger when there's no room below.
    top = Math.max(GUTTER, triggerRect.top - PICKER_HEIGHT_ESTIMATE - 4);
  }

  return { top, left };
}

// ─── Pill helper ───────────────────────────────────────────────────────────

function StatusPill({
  status,
  dimmed,
}: {
  readonly status: PostStatus;
  readonly dimmed: boolean;
}) {
  const pill = STATUS_PILL_STYLES[status];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-medium ${
        pill.className
      } ${dimmed ? "opacity-40" : ""}`}
    >
      {pill.label}
    </span>
  );
}

// ─── Main component ────────────────────────────────────────────────────────

export function StatusPicker({
  current,
  children,
  onSelect,
  disabled = false,
}: StatusPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [pos, setPos] = useState<PickerPosition>({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // SSR guard for createPortal target — null on the server, document.body
  // on the client. Computed once on mount.
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPortalTarget(typeof document !== "undefined" ? document.body : null);
  }, []);

  // ─── Grouped options + flat enabled list (memoized on `current`) ─────────
  const groups = useMemo(() => buildPickerOptions(current), [current]);
  const enabledStatuses = useMemo(() => flattenEnabledOptions(groups), [groups]);

  // Keyboard focus index. -1 = nothing focused.
  const [focusIdx, setFocusIdx] = useState<number>(-1);

  // Reset focus when opening / re-opening so arrow nav starts at the top.
  useEffect(() => {
    if (isOpen) setFocusIdx(-1);
  }, [isOpen]);

  // ─── Position the menu once on open + on resize/scroll while open ────────
  //
  // useLayoutEffect avoids a one-frame "menu at 0,0" flicker. Re-measures
  // on scroll/resize so the menu tracks the trigger even mid-scroll.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      setPos(computePosition(rect));
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true); // capture phase: catches inner-scroll
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [isOpen]);

  // ─── Outside-click ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (menuRef.current?.contains(t)) return;
      if (triggerRef.current?.contains(t)) return;
      setIsOpen(false);
    };
    // mousedown (not click) so the menu closes before any downstream
    // onClick handler — matches Notion / shadcn DropdownMenu behavior.
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [isOpen]);

  // ─── Keyboard ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsOpen(false);
        // Restore focus to the trigger so subsequent Tab/Shift+Tab is sane.
        triggerRef.current?.focus();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusIdx((i) => nextEnabledIndex(i, 1, enabledStatuses.length));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusIdx((i) => nextEnabledIndex(i, -1, enabledStatuses.length));
        return;
      }
      if (e.key === "Enter") {
        if (focusIdx < 0 || focusIdx >= enabledStatuses.length) return;
        e.preventDefault();
        const choice = enabledStatuses[focusIdx];
        setIsOpen(false);
        onSelect(choice);
        return;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isOpen, focusIdx, enabledStatuses, onSelect]);

  // ─── Handlers ────────────────────────────────────────────────────────────
  const handleTriggerClick = (e: React.MouseEvent) => {
    // Stop the click from bubbling to the row's onClick (which opens the
    // slideout). The picker is a sibling action on the same row.
    e.stopPropagation();
    if (disabled) return;
    setIsOpen((v) => !v);
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    // Prevent row-level Enter/Space handlers from swallowing the open.
    if (e.key === "Enter" || e.key === " ") {
      e.stopPropagation();
    }
  };

  const handleOptionClick = (status: PostStatus, enabled: boolean) => {
    if (!enabled) return;
    setIsOpen(false);
    onSelect(status);
  };

  // a11y: action MENU (no selected steady state) — use WAI-ARIA menu
  // pattern rather than listbox. Focus stays on the trigger and
  // aria-activedescendant points AT at the highlighted option
  // (codex-review-2 finding).
  const menuId = `status-picker-menu-${current}`;
  const activeStatusId =
    focusIdx >= 0 && focusIdx < enabledStatuses.length
      ? `status-picker-opt-${enabledStatuses[focusIdx]}`
      : undefined;

  // ─── Render ──────────────────────────────────────────────────────────────
  const currentPill = STATUS_PILL_STYLES[current];

  const menuContent = isOpen ? (
    <AnimatePresence>
      <motion.div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label="Change post status"
        aria-activedescendant={activeStatusId}
        tabIndex={-1}
        initial={{ opacity: 0, y: -4, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -4, scale: 0.98 }}
        transition={{ duration: 0.12, ease: "easeOut" }}
        className="fixed z-[9999] w-60 surface-card border border-themed rounded-xl shadow-2xl overflow-hidden text-themed"
        style={{ top: pos.top, left: pos.left }}
        // Stop bubbling so a click inside the menu (e.g. on a label) doesn't
        // bubble up to the row and open the slideout.
        onClick={(e) => e.stopPropagation()}
      >
        {/* CURRENT status header — highlighted */}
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

        {/* Grouped options */}
        <div className="py-1 max-h-72 overflow-y-auto">
          {groups.map((group) => (
            <div key={group.id} className="py-1">
              <div className="px-3 pb-1 text-[10px] uppercase tracking-wider text-themed-dim">
                {group.label}
              </div>
              <div role="group" aria-label={group.label} className="px-1">
                {group.options.map((opt) => {
                  const flatIdx = enabledStatuses.indexOf(opt.status);
                  const isFocused = flatIdx >= 0 && flatIdx === focusIdx;
                  const optId = `status-picker-opt-${opt.status}`;
                  return (
                    <button
                      key={opt.status}
                      id={optId}
                      type="button"
                      role="menuitem"
                      aria-disabled={!opt.enabled}
                      disabled={!opt.enabled}
                      tabIndex={-1}
                      title={opt.disabledReason}
                      onClick={() =>
                        handleOptionClick(opt.status, opt.enabled)
                      }
                      onMouseEnter={() => {
                        if (opt.enabled && flatIdx >= 0) setFocusIdx(flatIdx);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${
                        opt.enabled
                          ? isFocused
                            ? "bg-blue-600/10"
                            : "hover:bg-black/[0.04] dark:hover:bg-white/[0.04]"
                          : "cursor-not-allowed"
                      }`}
                    >
                      <StatusPill
                        status={opt.status}
                        dimmed={!opt.enabled}
                      />
                      {opt.current && (
                        <span className="text-[10px] text-themed-dim">
                          current
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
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
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        disabled={disabled}
        className="inline-flex items-center text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 rounded-md"
      >
        {children}
      </button>
      {menuContent && portalTarget ? createPortal(menuContent, portalTarget) : null}
    </>
  );
}
