"use client";

/**
 * CreatorDealEditor — a community coach edits one of a member's UGC deals:
 * its name, description and posts per day. Opened from the deal chip in
 * CreatorIdentityBlock; saves through PATCH
 * /api/org/members/[creatorId]/deals/[campaignId] (lib/org/member-deal-edit.ts
 * owns every rule; the limits here only shape the inputs).
 *
 * A bottom sheet on a phone, a popover anchored under the chip from `sm` up.
 * Portalled to <body>: the chip row scrolls sideways on a phone, and an
 * overflow container would clip anything anchored inside it.
 *
 * Only changed fields are sent, with the version the form was opened on. On a
 * 409 the server's sentence stays on screen and `onReload` refetches the page
 * payload; when a newer version of the deal arrives the form takes its values.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Minus, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useFocusTrap } from "@/lib/use-focus-trap";
import type { DealTerms } from "@/lib/org/member-deal-edit";

// The server's limits (lib/org/member-deal-edit.ts DEAL_*): that module reads
// the database, so the browser cannot import it. The server enforces them.
const NAME_MAX = 80;
const DESCRIPTION_MAX = 500;
const DAILY_MIN = 1;
const DAILY_MAX = 30;

const POPOVER_WIDTH = 352;
const GUTTER = 16;
const GAP = 6;

export interface CreatorDealEditorProps {
  creatorId: string;
  deal: DealTerms;
  /** The chip that opened the editor: the popover hangs under it from `sm` up. */
  anchor: HTMLElement | null;
  onClose: () => void;
  onSaved: (deal: DealTerms) => void;
  /** Refetch the page payload (after a 409) so a newer version flows back in. */
  onReload: () => void;
}

type Draft = { name: string; description: string; dailyVideos: number };

function draftOf(deal: DealTerms): Draft {
  return { name: deal.name, description: deal.description ?? "", dailyVideos: deal.dailyVideos };
}

function clampDaily(n: number): number {
  return Math.min(DAILY_MAX, Math.max(DAILY_MIN, Math.round(n)));
}

/** Fixed-position top/left for the popover, flipped above the chip when it would leave the viewport. */
function placeUnder(anchor: HTMLElement, height: number): { top: number; left: number } {
  const r = anchor.getBoundingClientRect();
  const left = Math.min(Math.max(GUTTER, r.left), window.innerWidth - POPOVER_WIDTH - GUTTER);
  const below = r.bottom + GAP;
  const fitsBelow = below + height <= window.innerHeight - GUTTER;
  const top = fitsBelow ? below : Math.max(GUTTER, r.top - GAP - height);
  return { top, left: Math.max(GUTTER, left) };
}

export function CreatorDealEditor({ creatorId, deal, anchor, onClose, onSaved, onReload }: CreatorDealEditorProps) {
  const ids = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [draft, setDraft] = useState<Draft>(() => draftOf(deal));
  const [dailyText, setDailyText] = useState(String(deal.dailyVideos));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // A newer version of this deal arrived (the reload after a 409): adopt it
  // during render, keeping the server's sentence on screen.
  const [version, setVersion] = useState(deal.updatedAt);
  if (deal.updatedAt !== version) {
    setVersion(deal.updatedAt);
    setDraft(draftOf(deal));
    setDailyText(String(deal.dailyVideos));
  }

  useEffect(() => setPortalTarget(document.body), []);
  useFocusTrap(panelRef, portalTarget !== null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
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
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [portalTarget, place, error]);

  const name = draft.name.trim();
  const description = draft.description.trim();
  const changes: Partial<Record<keyof Draft, string | number | null>> = {};
  if (name !== deal.name.trim()) changes.name = name;
  if (description !== (deal.description ?? "").trim()) changes.description = description || null;
  if (draft.dailyVideos !== deal.dailyVideos) changes.dailyVideos = draft.dailyVideos;
  const valid = name.length > 0 && name.length <= NAME_MAX && description.length <= DESCRIPTION_MAX;
  const canSave = valid && Object.keys(changes).length > 0 && !saving;

  const setDaily = (n: number) => {
    const v = clampDaily(n);
    setDraft((d) => ({ ...d, dailyVideos: v }));
    setDailyText(String(v));
  };

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/org/members/${encodeURIComponent(creatorId)}/deals/${encodeURIComponent(deal.id)}?orgKind=community`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...changes, expectedUpdatedAt: deal.updatedAt }),
        },
      );
      const body = (await res.json().catch(() => null)) as { deal?: DealTerms; error?: string } | null;
      if (res.ok && body?.deal) {
        onSaved(body.deal);
        return;
      }
      setError(typeof body?.error === "string" ? body.error : "Could not save this UGC deal.");
      if (res.status === 409) onReload();
    } catch {
      setError("Could not save this UGC deal.");
    } finally {
      setSaving(false);
    }
  };

  if (!portalTarget) return null;

  const style = pos
    ? ({ "--deal-pop-top": `${pos.top}px`, "--deal-pop-left": `${pos.left}px` } as React.CSSProperties)
    : undefined;

  return createPortal(
    <div className="fixed inset-0 z-50" data-testid="deal-editor">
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
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <h2 id={`${ids}-title`} className="text-body-sm font-semibold text-themed">
              Edit UGC deal
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1.5 grid h-7 w-7 place-content-center rounded-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>

          <div>
            <label htmlFor={`${ids}-name`} className="mb-1 block text-label text-themed-muted">
              Name
            </label>
            <input
              id={`${ids}-name`}
              value={draft.name}
              maxLength={NAME_MAX}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              className="glass-input h-10 w-full px-3 text-body-sm"
              aria-invalid={name.length === 0 || undefined}
            />
          </div>

          <div>
            <label htmlFor={`${ids}-description`} className="mb-1 block text-label text-themed-muted">
              Description
            </label>
            <textarea
              id={`${ids}-description`}
              value={draft.description}
              maxLength={DESCRIPTION_MAX}
              rows={3}
              onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              className="glass-input block w-full resize-y px-3 py-2 text-body-sm"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${ids}-daily`} className="text-label text-themed-muted">
              Posts per day
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setDaily(draft.dailyVideos - 1)}
                disabled={draft.dailyVideos <= DAILY_MIN}
                aria-label="Fewer posts per day"
                className="grid h-9 w-9 place-content-center rounded-control surface-secondary text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                  if (e.target.value !== "" && Number.isFinite(n)) {
                    setDraft((d) => ({ ...d, dailyVideos: clampDaily(n) }));
                  }
                }}
                onBlur={() => setDailyText(String(draft.dailyVideos))}
                className="glass-input nums h-9 w-14 px-1 text-center text-body-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <button
                type="button"
                onClick={() => setDaily(draft.dailyVideos + 1)}
                disabled={draft.dailyVideos >= DAILY_MAX}
                aria-label="More posts per day"
                className="grid h-9 w-9 place-content-center rounded-control surface-secondary text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Plus className="h-4 w-4" aria-hidden />
              </button>
            </div>
          </div>

          {error && (
            <p role="alert" className="text-body-sm text-[var(--color-danger)]" data-testid="deal-editor-error">
              {error}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!canSave} isLoading={saving}>
              Save
            </Button>
          </div>
        </form>
      </div>
    </div>,
    portalTarget,
  );
}
