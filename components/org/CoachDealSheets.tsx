"use client";

/**
 * The two small sheets a coach opens from the deal chips on a student's page:
 *
 *   AddDealSheet      name, posts per day, hashtags -> POST, then the caller
 *                     opens the full editor (CreatorDealEditor) for the new deal.
 *   ArchivedDealsSheet the student's archived UGC deals, each with Restore.
 *
 * Both sit in AnchoredSheet: a bottom sheet on a phone, a popover hung under
 * the control that opened it from `sm` up. Portalled to <body>: the chip row
 * scrolls sideways on a phone, and an overflow container would clip anything
 * anchored inside it.
 *
 * A refusal keeps the sheet open with the server's sentence (the plan cap,
 * a taken name, the rate limit). The server enforces every limit; the limits
 * here only shape the inputs.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Minus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { coachRequest, coachUrls, type ArchivedDeal, type CoachDeal } from "@/components/org/coach-api";

export const DEAL_NAME_MAX = 80;
export const DAILY_MIN = 1;
export const DAILY_MAX = 30;

const SHEET_WIDTH = 352;
const GUTTER = 16;
const GAP = 6;

export const FIELD_LABEL = "mb-1 block text-label text-themed-muted";
export const ICON_BUTTON =
  "grid h-7 w-7 place-content-center rounded-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const STEP_BUTTON =
  "grid h-9 w-9 place-content-center rounded-control surface-secondary text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function clampDaily(n: number): number {
  return Math.min(DAILY_MAX, Math.max(DAILY_MIN, Math.round(n)));
}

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
  // sheet marks the control it opens on (the Name field) with data-autofocus.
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

export function AddDealSheet({
  creatorId,
  anchor,
  onClose,
  onCreated,
}: {
  creatorId: string;
  anchor: HTMLElement | null;
  onClose: () => void;
  onCreated: (deal: CoachDeal) => void;
}) {
  const ids = useId();
  const [name, setName] = useState("");
  const [daily, setDaily] = useState(1);
  const [dailyText, setDailyText] = useState("1");
  const [hashtags, setHashtags] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The student's plan cap refused: another try can only fail the same way.
  const [capped, setCapped] = useState(false);

  const trimmed = name.trim();
  const canSave = trimmed.length > 0 && trimmed.length <= DEAL_NAME_MAX && !saving && !capped;

  const step = (n: number) => {
    const v = clampDaily(n);
    setDaily(v);
    setDailyText(String(v));
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const tags = hashtags.trim();
    const res = await coachRequest<{ deal?: CoachDeal }>(
      coachUrls.deals(creatorId),
      "POST",
      { name: trimmed, dailyVideos: daily, ...(tags ? { defaultHashtags: tags } : {}) },
      "Could not add this UGC deal.",
    );
    setSaving(false);
    if (res.ok && res.body.deal) onCreated(res.body.deal);
    else {
      setError(res.ok ? "Could not add this UGC deal." : res.error);
      setCapped(!res.ok && res.code === "DEAL_CAP");
    }
  };

  return (
    <AnchoredSheet anchor={anchor} title="Add UGC deal" onClose={onClose} testId="add-deal-sheet">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div>
          <label htmlFor={`${ids}-name`} className={FIELD_LABEL}>
            Name
          </label>
          <input
            id={`${ids}-name`}
            value={name}
            maxLength={DEAL_NAME_MAX}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Study Content"
            className="glass-input h-10 w-full px-3 text-body-sm"
            data-autofocus
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${ids}-daily`} className="text-label text-themed-muted">
            Posts per day
          </label>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => step(daily - 1)}
              disabled={daily <= DAILY_MIN}
              aria-label="Fewer posts per day"
              className={STEP_BUTTON}
            >
              <Minus className="h-4 w-4" aria-hidden />
            </button>
            <input
              id={`${ids}-daily`}
              type="number"
              inputMode="numeric"
              min={DAILY_MIN}
              max={DAILY_MAX}
              step={1}
              value={dailyText}
              onChange={(e) => {
                setDailyText(e.target.value);
                const n = Number(e.target.value);
                if (e.target.value !== "" && Number.isFinite(n)) setDaily(clampDaily(n));
              }}
              onBlur={() => setDailyText(String(daily))}
              className="glass-input nums h-9 w-14 px-1 text-center text-body-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <button
              type="button"
              onClick={() => step(daily + 1)}
              disabled={daily >= DAILY_MAX}
              aria-label="More posts per day"
              className={STEP_BUTTON}
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>

        <div>
          <label htmlFor={`${ids}-tags`} className={FIELD_LABEL}>
            Hashtags & @mentions
          </label>
          <input
            id={`${ids}-tags`}
            value={hashtags}
            onChange={(e) => {
              if (countHashtags(e.target.value) <= MAX_HASHTAGS) setHashtags(e.target.value);
            }}
            placeholder="#brand #ugc @brand"
            className="glass-input h-10 w-full px-3 text-body-sm"
          />
          <p className="mt-1 text-caption text-themed-dim">
            {`Up to ${MAX_HASHTAGS} hashtags. @mentions don't count.`}
          </p>
        </div>

        <SheetError message={error} testId="add-deal-error" />
        {capped && (
          <p className="text-caption text-themed-muted" data-testid="add-deal-cap-hint">
            To archive one, open that UGC deal from its chip.
          </p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!canSave} isLoading={saving}>
            Add UGC deal
          </Button>
        </div>
      </form>
    </AnchoredSheet>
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
