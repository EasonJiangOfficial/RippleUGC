"use client";

/**
 * ReviewLinkShare — the ONE place the brand-reviewer share link is rendered.
 *
 * Mounted by `PostCard` (compact, `variant="card"`), `PlannerSlideout`
 * (`variant="detail"`) and every planner row (`variant="row"`). Deliberately a
 * single shared component rather than one copy per surface: this affordance
 * decides whether a bearer credential is put on screen and whether a dead URL
 * is copyable, and two divergent copies of that decision is exactly how one of
 * them ends up wrong.
 *
 * PURELY PRESENTATIONAL. It performs no fetch, holds no post id, and cannot
 * mint. Everything it renders comes from `link`, which the server derived in
 * `lib/review-link/surface.ts`. That is what keeps a planner board of fifty
 * cards at zero extra requests and zero tokens minted as a side effect of
 * rendering.
 *
 * `link === null` means "this post may not have a public link" (no video yet,
 * or a kill switch is thrown) and renders NOTHING.
 *
 * THE OWNER SPECIFIED THIS UI PRECISELY, so the ACTIVE branch below is built to
 * the letter: the URL is visible as text AND is itself a link the creator can
 * click to see exactly what the brand sees, and a copy button appears on hover
 * inside the same field. What the spec did not say — and what makes the
 * difference between a working control and one that silently does not exist on
 * a phone — is handled by `useHoverRevealCapable` and `focus-within`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Check, Link2, AlertTriangle, Ban } from "lucide-react";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

/**
 * Is this a pointing device that can hover, on a viewport wide enough for a
 * hover-revealed control to be discoverable?
 *
 * The owner asked for the copy button to appear on hover. Hover is a capability
 * a LOT of devices do not have, and a control that exists only on `:hover`
 * simply DOES NOT EXIST on a phone. So the hover-reveal is applied only where
 * hovering is possible; everywhere else the button is permanently visible.
 *
 * `min-width: 640px` is in the query on purpose and is not redundant with
 * `pointer: fine`: a desktop browser at a narrow width is a fine pointer, but a
 * 390px-wide layout has no room to spare for a control the user has to go
 * looking for. Below `sm` the button is always shown.
 *
 * FAILS VISIBLE. The initial state is `false` (= always show), so a
 * server-render, a browser without `matchMedia`, and the first paint all render
 * the button. The worst case is a button that is briefly visible before it
 * starts hiding — never a button that is missing.
 */
const HOVER_REVEAL_QUERY = "(hover: hover) and (pointer: fine) and (min-width: 640px)";

function useHoverRevealCapable(): boolean {
  const [capable, setCapable] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia(HOVER_REVEAL_QUERY);
    const apply = () => setCapable(mq.matches);
    apply();
    // `addEventListener` on MediaQueryList is unsupported in older Safari;
    // there is no fallback here on purpose — losing the listener only means the
    // reveal mode stops tracking a resize, which degrades to "always visible".
    mq.addEventListener?.("change", apply);
    return () => mq.removeEventListener?.("change", apply);
  }, []);
  return capable;
}

/**
 * Copy `text`, degrading instead of throwing.
 *
 * `navigator.clipboard` is undefined in any NON-SECURE context (plain http on
 * a LAN IP, an embedded webview), so reaching straight for
 * `navigator.clipboard.writeText` is a TypeError, not a rejected promise — a
 * bare try/catch around an await would still crash the click handler in some
 * engines. Probe for the API first, then fall back to the legacy
 * selection-based copy, and only then report failure.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path — a rejected writeText (permissions
    // policy, focus loss) is still recoverable via execCommand.
  }

  try {
    if (typeof document === "undefined") return false;
    const ta = document.createElement("textarea");
    ta.value = text;
    // Keep it off-screen but focusable; `readOnly` stops mobile keyboards.
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.("copy") ?? false;
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Human expiry hint. Coarse on purpose — the exact second is noise. */
function expiryLabel(expiresAt: string, now: number): string {
  const ms = new Date(expiresAt).getTime() - now;
  if (!Number.isFinite(ms) || ms <= 0) return "Expires soon";
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 1) return "Expires in under an hour";
  if (hours < 24) return `Expires in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `Expires in ${days} day${days === 1 ? "" : "s"}`;
}

export interface ReviewLinkShareProps {
  /** Server-derived view. `null` = post ineligible; render nothing. */
  link: ReviewLinkSurface | null;
  /**
   * `card`   = one dense row inside a post card;
   * `detail` = slide-out panel (the full field + expiry copy);
   * `row`    = a planner table row — see the ROW VARIANT note below.
   */
  variant?: "card" | "detail" | "row";
  className?: string;
}

/**
 * ── ROW VARIANT — the owner's "on all Ripple rows, with a hover copy button" ──
 *
 * A planner row is a 6-column grid at `text-xs` with a 44px thumbnail; there is
 * no room for a 60-character URL, so the row renders a LABEL ("Review link")
 * that is itself the anchor, plus an icon-only copy button. It sits in the same
 * marker stack as "Filled from Drive" and the script-drop chip, which is where
 * a creator already looks for per-row provenance.
 *
 * IT IS ALSO THE CREATOR-VISIBLE INDICATOR, and that is why the LABEL is never
 * hover-gated. Dropping the two-party consent gate (see `lib/review-link/gate.ts`)
 * took away the creator's veto over a public URL pointing at a video on their
 * own connected account. The compensating control is that they can always SEE
 * the link exists on their own row without hovering, clicking, or opening
 * anything. Only the COPY button is revealed on hover — hiding the fact of the
 * link would defeat the point.
 *
 * The reveal binds to the ROW's `group`, not to this component's own box: the
 * owner asked for the button to appear when you hover the row, and a reveal
 * scoped to a 90px chip would make the user hunt for the thing that reveals the
 * thing. `group-focus-within` + `focus-visible` keep it reachable by keyboard,
 * and `useHoverRevealCapable` keeps it permanently visible on touch.
 *
 * STATES: `NONE` renders nothing here (a row is not the place to explain why a
 * pre-auto-mint attach has no token — the slide-out's `detail` variant does
 * that). `EXPIRED` / `REVOKED` render a muted marker with NO url, so a dead
 * link is legible but never copyable.
 */

/**
 * `flex w-fit`, deliberately NOT `inline-flex`.
 *
 * The row's marker stack ("Filled from Drive", the script-drop chip, the
 * format-context chip) is a column of `inline-flex` spans with no separator
 * between them — JSX strips the newline whitespace, so any two that fit on one
 * line render EDGE TO EDGE with no gap. Adding a fourth marker made that
 * collision reachable in the ordinary case (a Drive-filled row with a link
 * read "Filled from DriveReview link"), which the first screenshot caught.
 *
 * A block-level flex box always starts its own line, so the marker cannot
 * collide with whatever precedes it no matter which combination a row has.
 * `w-fit` keeps the box the width of its contents rather than the whole cell,
 * so the button's hover/focus target stays over the control itself.
 */
const ROW_SHELL = "flex w-fit max-w-full items-center gap-1";
export function ReviewLinkShare({
  link,
  variant = "card",
  className,
}: ReviewLinkShareProps) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const urlRef = useRef<HTMLElement | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverReveal = useHoverRevealCapable();

  const url = link?.url ?? null;

  // Clear the pending "Copied" reset on unmount — the slide-out closes while
  // this timer is in flight every time someone copies and immediately dismisses.
  useEffect(
    () => () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    },
    [],
  );

  const handleCopy = useCallback(
    async (e: React.MouseEvent) => {
      // The post card is itself a click target that routes to /posts/[id], and
      // in the slide-out this sits inside other handlers. Never let a copy
      // navigate the page out from under the user.
      e.preventDefault();
      e.stopPropagation();
      if (!url) return;

      const ok = await copyTextToClipboard(url);
      setCopied(ok);
      setFailed(!ok);
      if (!ok) {
        // Last resort: put the URL in the user's selection so ⌘C works.
        try {
          const node = urlRef.current;
          if (node && typeof window !== "undefined") {
            const range = document.createRange();
            range.selectNodeContents(node);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        } catch {
          // Selection is a nicety; failure here changes nothing.
        }
      }
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => {
        setCopied(false);
        setFailed(false);
      }, 2500);
    },
    [url],
  );

  // Ineligible → the affordance does not exist for this post.
  if (!link) return null;

  if (variant === "row") {
    // A planner row is a click target (opens the slide-out) AND carries
    // dnd-kit's drag listeners on its container. Every interactive element in
    // here therefore stops both the click and an Enter/Space keydown from
    // reaching it — the same guard the row's delete button already uses.
    const stopKeys = (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    };

    if (link.state === "NONE") return null;

    if (link.state === "EXPIRED" || link.state === "REVOKED") {
      const revoked = link.state === "REVOKED";
      return (
        <span
          data-testid="review-link-share"
          data-review-link-state={link.state}
          className={`${ROW_SHELL} text-[10px] text-themed-dim ${className ?? ""}`}
        >
          {revoked ? (
            <Ban className="w-3 h-3 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
          )}
          <span className="whitespace-nowrap">
            {revoked ? "Review link revoked" : "Review link expired"}
          </span>
        </span>
      );
    }

    return (
      <span
        data-testid="review-link-share"
        data-review-link-state="ACTIVE"
        className={`${ROW_SHELL} ${className ?? ""}`}
      >
        {/* ALWAYS VISIBLE — this is the creator's indicator that a live public
            URL exists for their video, not a hover-revealed extra. */}
        <a
          ref={urlRef as React.RefObject<HTMLAnchorElement>}
          href={url ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={stopKeys}
          data-testid="review-link-url"
          className="inline-flex items-center gap-1 rounded text-[10px] font-medium text-blue-600 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:text-blue-400"
        >
          <Link2 className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span className="whitespace-nowrap">Review link</span>
        </a>
        <button
          type="button"
          onClick={handleCopy}
          onKeyDown={stopKeys}
          aria-label="Copy brand review link"
          data-testid="review-link-copy"
          // `p-1` + a 14px glyph, matching the row's delete button — the icon is
          // 10px-scale like everything else in the marker stack, but the HIT
          // AREA must not be, especially on touch where this button is
          // permanently visible and there is no hover to aim with.
          //
          // Never removed from the DOM and never `pointer-events: none`, so it
          // keeps its place in the tab order whichever branch applies.
          className={`inline-flex shrink-0 items-center gap-1 rounded p-1 text-[10px] font-medium text-themed-dim transition-opacity duration-150 hover:bg-black/5 hover:text-themed focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:hover:bg-white/10 ${
            hoverReveal
              ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              : ""
          }`}
        >
          {copied ? (
            <>
              <Check
                className="w-3.5 h-3.5 text-emerald-500"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">Copied</span>
            </>
          ) : failed ? (
            <>
              <AlertTriangle
                className="w-3.5 h-3.5 text-amber-500"
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">Press ⌘C</span>
            </>
          ) : (
            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </button>
        <span className="sr-only" role="status" aria-live="polite">
          {copied ? "Review link copied" : failed ? "Copy failed" : ""}
        </span>
      </span>
    );
  }

  const compact = variant === "card";
  const shell = compact
    ? "flex items-center gap-2 min-w-0 w-full"
    : "flex flex-col gap-2 rounded-xl border border-themed surface-secondary p-3";

  // ── Dead states: no URL is rendered, so nothing dead can be copied. ──────
  if (link.state === "EXPIRED" || link.state === "REVOKED") {
    const revoked = link.state === "REVOKED";
    const Icon = revoked ? Ban : AlertTriangle;
    return (
      <div
        className={`${shell} ${className ?? ""}`}
        data-testid="review-link-share"
        data-review-link-state={link.state}
      >
        <span
          className={`inline-flex items-center gap-1.5 text-xs ${
            revoked
              ? "text-themed-dim"
              : "text-amber-600 dark:text-amber-400"
          }`}
        >
          <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{revoked ? "Review link revoked" : "Review link expired"}</span>
        </span>
        {!compact && (
          <p className="text-xs text-themed-dim">
            {revoked
              ? "This link was switched off and no longer opens. Regenerate one to share this video again."
              : "Links last 7 days. Regenerate one to share this video again."}
          </p>
        )}
      </div>
    );
  }

  // ── Eligible but never shared. Not an error state. ──────────────────────
  if (link.state === "NONE") {
    return (
      <div
        className={`${shell} ${className ?? ""}`}
        data-testid="review-link-share"
        data-review-link-state="NONE"
      >
        <span className="inline-flex items-center gap-1.5 text-xs text-themed-dim">
          <Link2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>No review link yet</span>
        </span>
        {!compact && (
          <p className="text-xs text-themed-dim">
            A reviewer link is created automatically when a video is attached
            to this row. This one hasn&apos;t been given one yet — re-attach the
            video to generate a link.
          </p>
        )}
      </div>
    );
  }

  // ── ACTIVE: the only branch that renders a copyable URL. ────────────────
  return (
    <div
      className={`${shell} ${className ?? ""}`}
      data-testid="review-link-share"
      data-review-link-state="ACTIVE"
    >
      {!compact && (
        <div className="flex items-center gap-1.5 text-xs font-medium text-themed">
          <Link2 className="h-3.5 w-3.5 text-blue-500" aria-hidden="true" />
          <span>Brand review link</span>
        </div>
      )}

      {/* ── The field: one control, URL + copy ─────────────────────────────
          `group` + `focus-within` is what makes the hover-reveal reachable by
          keyboard: tabbing to the LINK reveals the copy button sitting beside
          it, so the pair can be operated without a mouse at all.

          `max-w-xl` on the card: a review URL is ~60 characters, and letting
          the field span a full-width desktop card left the Copy button
          stranded at the far right edge, visually detached from the thing it
          copies. Capping it keeps the pair reading as one control. */}
      <div
        data-testid="review-link-field"
        className={`group flex items-center gap-2 min-w-0 w-full rounded-md bg-black/5 pr-1 transition-colors focus-within:bg-black/[0.07] dark:bg-white/5 dark:focus-within:bg-white/10 ${
          compact ? "max-w-xl" : ""
        }`}
      >
        <Link2
          className="ml-2 h-3.5 w-3.5 shrink-0 text-blue-500"
          aria-hidden="true"
        />
        {/* THE URL IS A REAL LINK. The owner: "so a creator can just click on
            it and view it themself". New tab so opening the preview does not
            destroy the slide-out they are working in.

            TRUNCATION IS CSS-ONLY (`truncate`), never a JS-shortened string.
            That is deliberate and it is the classic silent bug in this
            pattern: the visible text is clipped by the browser while `href`
            and the value handed to the clipboard remain the COMPLETE url, so
            a copy can never yield a broken half-link.

            No `title` attribute — a bearer credential should not ride along in
            an attribute that other tooling serializes into tooltips and logs. */}
        <a
          ref={urlRef as React.RefObject<HTMLAnchorElement>}
          href={url ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          data-testid="review-link-url"
          // A DOTTED UNDERLINE AT REST, solid + blue on hover. The owner's
          // reason for showing the URL at all is "so a creator can just click
          // on it and view it themself" — and a monospace string in a grey
          // field reads as inert text, not as something to click. The dotted
          // rule is the cheapest honest signal that it is interactive without
          // turning a 60-character token into a loud blue banner.
          className="flex-1 min-w-0 truncate rounded-md py-1 font-mono text-[11px] leading-5 text-themed-muted underline decoration-dotted decoration-1 underline-offset-2 transition-colors hover:text-blue-600 hover:decoration-solid focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:hover:text-blue-400"
        >
          {url}
        </a>
        <button
          type="button"
          onClick={handleCopy}
          aria-label="Copy brand review link"
          data-testid="review-link-copy"
          // REVEAL RULES, in order of importance:
          //   - `hoverReveal === false` (touch, coarse pointer, or a narrow
          //     viewport) → no opacity class at all, so the button is simply
          //     always there. A hover-only control does not exist on a phone.
          //   - otherwise hidden until the group is hovered OR anything inside
          //     it takes focus OR the button itself is focused.
          // It is NEVER removed from the DOM and never gets `pointer-events:
          // none`, so it stays in the tab order and keeps its accessible name
          // whichever branch applies — invisible is a paint state here, not an
          // existence state.
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border border-themed bg-[var(--surface)] px-2 py-1 text-xs font-medium text-themed transition-opacity duration-150 hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:hover:bg-white/10 ${
            hoverReveal
              ? "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              : ""
          }`}
        >
          {copied ? (
            <>
              <Check
                className="h-3.5 w-3.5 text-emerald-500"
                aria-hidden="true"
              />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {/* Politeness: announce the outcome without stealing focus. */}
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? "Review link copied" : failed ? "Copy failed" : ""}
      </span>

      {failed && (
        <p className="w-full text-xs text-amber-600 dark:text-amber-400">
          Couldn&apos;t copy automatically — the link is selected, press
          &#8984;C.
        </p>
      )}

      {!compact && link.expiresAt && (
        <p className="text-xs text-themed-dim">
          {expiryLabel(link.expiresAt, Date.now())}. Anyone with this link can
          watch the video and leave feedback.
        </p>
      )}
    </div>
  );
}
