"use client";

/**
 * The small sheets a coach opens from a student's identity block: "Archived
 * (n)" lists their archived UGC deals, each with Restore; "n accounts not on a
 * UGC deal" picks the deal to link them to (then that deal's panel opens on
 * "Link an account"). (Adding a deal is the AddDealPanel slideout.) Plus the
 * field constants the coach's deal forms share.
 *
 * AnchoredSheet is a bottom sheet on a phone, a popover hung under the control
 * that opened it from `sm` up. Portalled to <body>: the chip row scrolls
 * sideways on a phone, and an overflow container would clip anything anchored
 * inside it.
 *
 * A refusal keeps the sheet open with the server's sentence. The server
 * enforces every limit; the limits here only shape the inputs.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Building2, ChevronRight, Handshake, UserRound, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { coachRequest, coachUrls, type ArchivedDeal } from "@/components/org/coach-api";

export const DEAL_NAME_MAX = 80;
export const DAILY_MIN = 1;
export const DAILY_MAX = 30;

const SHEET_WIDTH = 352;
const GUTTER = 16;
const GAP = 6;

export const FIELD_LABEL = "mb-1 block text-label text-themed-muted";
export const ICON_BUTTON =
  "grid h-7 w-7 place-content-center rounded-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Fixed-position top/left, flipped above the anchor when it would leave the viewport. */
function placeUnder(anchor: HTMLElement, height: number): { top: number; left: number } {
  const r = anchor.getBoundingClientRect();
  const left = Math.min(Math.max(GUTTER, r.left), window.innerWidth - SHEET_WIDTH - GUTTER);
  const below = r.bottom + GAP;
  const fitsBelow = below + height <= window.innerHeight - GUTTER;
  const top = fitsBelow ? below : Math.max(GUTTER, r.top - GAP - height);
  return { top, left: Math.max(GUTTER, left) };
}

export function AnchoredSheet({
  anchor,
  title,
  onClose,
  testId,
  children,
}: {
  anchor: HTMLElement | null;
  title: string;
  onClose: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  const ids = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => setPortalTarget(document.body), []);
  useFocusTrap(panelRef, portalTarget !== null);
  // The trap focuses the first control, which is the header's close X. A
  // sheet marks the control it opens on (the first Restore) with data-autofocus.
  // Declared after the trap, so this runs after it.
  useEffect(() => {
    if (portalTarget) panelRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
  }, [portalTarget]);

  useEffect(() => {
    // An open SelectField menu handles Escape first and prevents it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const place = useCallback(() => {
    if (!anchor || !panelRef.current) return;
    setPos(placeUnder(anchor, panelRef.current.offsetHeight));
  }, [anchor]);

  useLayoutEffect(() => {
    if (!portalTarget) return;
    place();
    // The sheet grows when an error line appears: re-place it.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    if (ro && panelRef.current) ro.observe(panelRef.current);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [portalTarget, place]);

  if (!portalTarget) return null;

  const style = pos
    ? ({ "--deal-pop-top": `${pos.top}px`, "--deal-pop-left": `${pos.left}px` } as React.CSSProperties)
    : undefined;

  return createPortal(
    <div className="fixed inset-0 z-50" data-testid={testId}>
      <div aria-hidden className="absolute inset-0 bg-[var(--scrim)] sm:bg-transparent" onClick={onClose} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        style={style}
        className={`glass-panel overlay-shadow absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto rounded-b-none p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:bottom-auto sm:right-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[22rem] sm:rounded-b-[var(--radius-card)] sm:pb-4 sm:left-[var(--deal-pop-left)] sm:top-[var(--deal-pop-top)] ${
          pos ? "" : "sm:invisible"
        }`}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id={`${ids}-title`} className="text-body-sm font-semibold text-themed">
            {title}
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className={`-mr-1.5 ${ICON_BUTTON}`}>
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        {children}
      </div>
    </div>,
    portalTarget,
  );
}

export function SheetError({ message, testId }: { message: string | null; testId?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-body-sm text-[var(--color-danger)]" data-testid={testId}>
      {message}
    </p>
  );
}

/** "Oct 30" this year, "Oct 30, 2025" before. */
function formatArchivedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

export function ArchivedDealsSheet({
  creatorId,
  deals,
  anchor,
  onClose,
  onRestored,
}: {
  creatorId: string;
  deals: readonly ArchivedDeal[];
  anchor: HTMLElement | null;
  onClose: () => void;
  onRestored: (id: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const restore = async (id: string) => {
    setBusy(id);
    setError(null);
    const res = await coachRequest(coachUrls.archive(creatorId, id), "DELETE", undefined, "Could not restore this UGC deal.");
    setBusy(null);
    if (res.ok) onRestored(id);
    else setError(res.error);
  };

  return (
    <AnchoredSheet anchor={anchor} title="Archived UGC deals" onClose={onClose} testId="archived-deals-sheet">
      <ul className="-mx-1 divide-y divide-[var(--glass-border)]">
        {deals.map((d, i) => (
          <li key={d.id} className="flex items-center justify-between gap-3 px-1 py-2">
            <span className="min-w-0">
              <span className="block truncate text-body-sm text-themed" title={d.name}>
                {d.name}
              </span>
              <span className="nums block text-caption text-themed-dim">{`Archived ${formatArchivedAt(d.archivedAt)}`}</span>
            </span>
            <Button
              data-autofocus={i === 0 ? true : undefined}
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void restore(d.id)}
              isLoading={busy === d.id}
              disabled={busy !== null}
              aria-label={`Restore ${d.name}`}
            >
              Restore
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <div className="mt-2">
          <SheetError message={error} testId="archived-error" />
        </div>
      )}
    </AnchoredSheet>
  );
}

/**
 * "n accounts not on a UGC deal": pick the deal to link them to. The deal's
 * panel then opens on "Link an account", where every one of them is listed.
 */
export function LinkToDealSheet({
  deals,
  anchor,
  onClose,
  onPick,
}: {
  deals: readonly { id: string; name: string; brandSponsored: boolean; accountCount: number }[];
  anchor: HTMLElement | null;
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  return (
    <AnchoredSheet anchor={anchor} title="Link to a UGC deal" onClose={onClose} testId="link-to-deal-sheet">
      <ul className="-mx-2" aria-label="Their UGC deals">
        {deals.map((d, i) => {
          const Icon = d.brandSponsored ? Building2 : Handshake;
          return (
            <li key={d.id}>
              <button
                type="button"
                data-autofocus={i === 0 ? true : undefined}
                onClick={() => onPick(d.id)}
                className="flex w-full items-center gap-2 rounded-control px-2 py-2 text-left transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-body-sm text-themed" title={d.name}>
                  {d.name}
                </span>
                <span className="nums inline-flex shrink-0 items-center gap-0.5 text-caption text-themed-dim" aria-label={accountsLabel(d.accountCount)}>
                  <UserRound className="h-3 w-3" aria-hidden />
                  {d.accountCount}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-themed-dim" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </AnchoredSheet>
  );
}

/** "1 account", "3 accounts". */
export const accountsLabel = (n: number) => `${n} account${n === 1 ? "" : "s"}`;
